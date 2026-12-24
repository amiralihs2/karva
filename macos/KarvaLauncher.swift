// Karva.app: the local Karva server in its own Mac window.
// Launch starts `scripts/app.ts` and shows the workspace in a WebKit window. Karva's own pages stay in
// the window; other sites (ChatGPT sign-in, help links) open in the default browser. Quit stops the server.
import AppKit
import WebKit

final class Launcher: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler {
  private let info = Bundle.main.infoDictionary ?? [:]
  private var server: Process?
  private var workspaceURL: URL?
  private var recentOutput: [String] = []
  private var quitting = false
  private var finishingUpdate = false
  private var window: NSWindow?
  private var webView: WKWebView?
  private var popups: [WKWebView] = []
  private var downloads: [ObjectIdentifier: URL] = [:]

  // MARK: Server

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    startServer()
  }

  private func startServer() {
    recentOutput = []
    guard let repository = info["KarvaRepository"] as? String, FileManager.default.fileExists(atPath: repository + "/scripts/app.ts") else {
      return fail("Karva's project folder was not found. Rebuild the app with `npm run mac:app` from the Karva folder.")
    }
    // Undoes an update that was cut off by a power loss or forced quit, before anything depends on it.
    let recovery = Process()
    recovery.executableURL = URL(fileURLWithPath: "/bin/sh")
    recovery.arguments = [repository + "/scripts/recover-update.sh"]
    let problem = Pipe()
    recovery.standardError = problem
    if (try? recovery.run()) != nil {
      let message = String(data: problem.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
      recovery.waitUntilExit()
      if recovery.terminationStatus != 0 { return fail(message) }
    }
    let process = Process()
    process.environment = ProcessInfo.processInfo.environment.merging(["KARVA_APP_PATH": Bundle.main.bundlePath]) { $1 }
    process.currentDirectoryURL = URL(fileURLWithPath: repository)
    if let node = info["KarvaNode"] as? String, FileManager.default.isExecutableFile(atPath: node) {
      process.executableURL = URL(fileURLWithPath: node)
      process.arguments = ["--import", "tsx", "scripts/app.ts", "--production", "--no-open"]
    } else {
      // Fall back to the login shell's PATH when the node used at build time is gone.
      process.executableURL = URL(fileURLWithPath: "/bin/zsh")
      process.arguments = ["-lc", "exec node --import tsx scripts/app.ts --production --no-open"]
    }
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      // At the end of output the handler would otherwise be called again and again.
      if data.isEmpty { handle.readabilityHandler = nil; return }
      guard let text = String(data: data, encoding: .utf8) else { return }
      DispatchQueue.main.async { self?.read(text) }
    }
    process.terminationHandler = { [weak self] finished in
      DispatchQueue.main.async { self?.serverEnded(finished.terminationStatus) }
    }
    do { try process.run(); server = process }
    catch { fail("Karva could not start: \(error.localizedDescription)") }
  }

  private func read(_ text: String) {
    for line in text.split(whereSeparator: \.isNewline).map(String.init) {
      recentOutput = Array((recentOutput + [line]).suffix(12))
      if line.hasPrefix("Karva is finishing an update") { finishingUpdate = true }
      for prefix in ["Karva is ready: ", "Karva is already running: "] where line.hasPrefix(prefix) {
        if let url = URL(string: String(line.dropFirst(prefix.count))) { workspaceURL = url; showWorkspace(loading: url) }
      }
    }
  }

  private func serverEnded(_ status: Int32) {
    server = nil
    if quitting { return NSApp.reply(toApplicationShouldTerminate: true) }
    // After an update the server asks for a restart (75), or for this app to reopen as its new version (76).
    if status == 75 { return startServer() }
    if status == 76 { return reopen() }
    // Exit 0 after "already running": another Karva owns the server and this window shows it.
    if status == 0, workspaceURL != nil { return }
    fail("Karva stopped unexpectedly.\n\n" + recentOutput.suffix(6).joined(separator: "\n"))
  }

  private func reopen() {
    let opener = Process()
    opener.executableURL = URL(fileURLWithPath: "/bin/sh")
    opener.arguments = ["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec /usr/bin/open \"$2\"", "sh", String(ProcessInfo.processInfo.processIdentifier), Bundle.main.bundlePath]
    do { try opener.run(); NSApp.terminate(nil) } catch { startServer() }
  }

  private func fail(_ message: String) {
    let alert = NSAlert()
    alert.messageText = "Karva"
    alert.informativeText = message
    alert.alertStyle = .warning
    alert.runModal()
    quitting = false
    server?.terminate()
    exit(1)
  }

  // MARK: Window

  private func showWorkspace(loading fresh: URL? = nil) {
    guard let url = workspaceURL else { return }
    if window == nil {
      let configuration = WKWebViewConfiguration()
      configuration.websiteDataStore = .default()
      configuration.userContentController.add(self, name: "karva")
      let web = WKWebView(frame: .zero, configuration: configuration)
      web.navigationDelegate = self
      web.uiDelegate = self
      web.allowsBackForwardNavigationGestures = true
      if #available(macOS 13.3, *) { web.isInspectable = true }
      let created = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
      created.title = "Karva"
      created.minSize = NSSize(width: 420, height: 560)
      created.contentView = web
      created.isReleasedWhenClosed = false
      created.tabbingMode = .disallowed
      created.delegate = self
      if !created.setFrameUsingName("KarvaWorkspace") { created.center() }
      created.setFrameAutosaveName("KarvaWorkspace")
      window = created
      webView = web
      web.load(URLRequest(url: url))
    } else if let fresh {
      // A restarted server has a new private link.
      webView?.load(URLRequest(url: fresh))
    }
    window?.makeKeyAndOrderFront(nil)
    NSApp.activate()
  }

  // The page reports that its server was replaced, e.g. by an update of a Karva started in Terminal.
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    if message.body as? String == "reconnect", server == nil, !quitting { startServer() }
  }

  private func isWorkspace(_ url: URL) -> Bool {
    guard let workspaceURL else { return false }
    return url.scheme == workspaceURL.scheme && url.host == workspaceURL.host && url.port == workspaceURL.port
  }

  // MARK: Navigation

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { return decisionHandler(.cancel) }
    // A file made by the page is saved. Shown, it would replace the workspace, and there is no way back.
    if ["about", "blob", "data"].contains(url.scheme ?? "") { return decisionHandler(action.shouldPerformDownload ? .download : .allow) }
    if isWorkspace(url) {
      if action.shouldPerformDownload { return decisionHandler(.download) }
      // A hidden pop-up may only open the sign-in start page, which then redirects to ChatGPT.
      if popups.contains(webView), !url.path.hasPrefix("/auth/start/") {
        self.webView?.load(action.request)
        close(popup: webView)
        return decisionHandler(.cancel)
      }
      return decisionHandler(.allow)
    }
    NSWorkspace.shared.open(url)
    if popups.contains(webView) { close(popup: webView) }
    decisionHandler(.cancel)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased() ?? ""
    decisionHandler(!response.canShowMIMEType || disposition.hasPrefix("attachment") ? .download : .allow)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

  // Links with target="_blank" and window.open(): external pages go to the browser; the sign-in pop-up stays hidden.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url, url.scheme == "http" || url.scheme == "https" {
      if isWorkspace(url) { self.webView?.load(action.request) } else { NSWorkspace.shared.open(url) }
      return nil
    }
    let popup = WKWebView(frame: .zero, configuration: configuration)
    popup.navigationDelegate = self
    popup.uiDelegate = self
    popups.append(popup)
    return popup
  }

  func webViewDidClose(_ webView: WKWebView) { close(popup: webView) }

  private func close(popup: WKWebView) {
    popup.stopLoading()
    popups.removeAll { $0 == popup }
  }

  // MARK: Files

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    guard let window else { return completionHandler(panel.runModal() == .OK ? panel.urls : nil) }
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor (URL?) -> Void) {
    let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    let name = (suggestedFilename as NSString).deletingPathExtension
    let ext = (suggestedFilename as NSString).pathExtension
    var target = folder.appendingPathComponent(suggestedFilename)
    var copy = 2
    while FileManager.default.fileExists(atPath: target.path) {
      target = folder.appendingPathComponent(ext.isEmpty ? "\(name) \(copy)" : "\(name) \(copy).\(ext)")
      copy += 1
    }
    downloads[ObjectIdentifier(download)] = target
    completionHandler(target)
  }

  func downloadDidFinish(_ download: WKDownload) {
    if let target = downloads.removeValue(forKey: ObjectIdentifier(download)) { NSWorkspace.shared.activateFileViewerSelecting([target]) }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    downloads.removeValue(forKey: ObjectIdentifier(download))
  }

  // MARK: Menus

  private func buildMenu() {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let item = NSMenuItem()
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      item.submenu = menu
      main.addItem(item)
      return menu
    }
    func entry(_ title: String, _ action: Selector?, _ key: String, _ modifiers: NSEvent.ModifierFlags = .command, target: AnyObject? = nil) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      item.target = target
      return item
    }
    _ = submenu("Karva", [
      entry("About Karva", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
      entry("Check for Updates…", #selector(checkForUpdates), "", target: self),
      .separator(),
      entry("Open in Browser", #selector(openInBrowser), "b", [.command, .shift], target: self),
      .separator(),
      entry("Hide Karva", #selector(NSApplication.hide(_:)), "h"),
      entry("Quit Karva", #selector(NSApplication.terminate(_:)), "q"),
    ])
    _ = submenu("Edit", [
      entry("Undo", Selector(("undo:")), "z"),
      entry("Redo", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      entry("Cut", #selector(NSText.cut(_:)), "x"),
      entry("Copy", #selector(NSText.copy(_:)), "c"),
      entry("Paste", #selector(NSText.paste(_:)), "v"),
      entry("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    _ = submenu("View", [
      entry("Reload", #selector(reload), "r", target: self),
      .separator(),
      entry("Actual Size", #selector(actualSize), "0", target: self),
      entry("Zoom In", #selector(zoomIn), "=", target: self),
      entry("Zoom Out", #selector(zoomOut), "-", target: self),
    ])
    let windowMenu = submenu("Window", [
      entry("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"),
      entry("Zoom", #selector(NSWindow.performZoom(_:)), ""),
      entry("Close", #selector(NSWindow.performClose(_:)), "w"),
    ])
    NSApp.mainMenu = main
    NSApp.windowsMenu = windowMenu
  }

  @objc private func openInBrowser() { if let url = webView?.url ?? workspaceURL { NSWorkspace.shared.open(url) } }
  @objc private func checkForUpdates() {
    showWorkspace()
    webView?.evaluateJavaScript("location.hash = '#/settings'; window.dispatchEvent(new Event('karva-check-updates'))")
  }
  @objc private func reload() { webView?.reload() }
  @objc private func actualSize() { webView?.pageZoom = 1 }
  @objc private func zoomIn() { if let web = webView { web.pageZoom = min(web.pageZoom + 0.1, 2) } }
  @objc private func zoomOut() { if let web = webView { web.pageZoom = max(web.pageZoom - 0.1, 0.6) } }

  // MARK: App lifecycle

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    let menu = NSMenu()
    menu.addItem(withTitle: "Open in Browser", action: #selector(openInBrowser), keyEquivalent: "").target = self
    return menu
  }

  // Closing the window keeps Karva running in the Dock; clicking the icon brings it back.
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    showWorkspace()
    return false
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let server, server.isRunning else { return .terminateNow }
    quitting = true
    server.interrupt() // SIGINT: scripts/app.ts closes the server and releases its lock.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      // Never stop halfway through an update; quitting completes when it is done.
      guard let self, self.server?.isRunning == true, !self.finishingUpdate else { return }
      self.server?.terminate()
    }
    return .terminateLater
  }
}

let app = NSApplication.shared
let delegate = Launcher()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
