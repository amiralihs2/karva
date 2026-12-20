// Karva.app: a Dock launcher for the local Karva server.
// Launch starts `scripts/app.ts`, opens the workspace link it prints, and keeps the server
// running while the app is open. Clicking the Dock icon reopens the workspace; Quit stops it.
import AppKit

final class Launcher: NSObject, NSApplicationDelegate {
  private let info = Bundle.main.infoDictionary ?? [:]
  private var server: Process?
  private var workspaceURL: URL?
  private var recentOutput: [String] = []
  private var quitting = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    buildMenu()
    guard let repository = info["KarvaRepository"] as? String, FileManager.default.fileExists(atPath: repository + "/scripts/app.ts") else {
      return fail("Karva's project folder was not found. Rebuild the app with `npm run mac:app` from the Karva folder.")
    }
    let process = Process()
    process.currentDirectoryURL = URL(fileURLWithPath: repository)
    if let node = info["KarvaNode"] as? String, FileManager.default.isExecutableFile(atPath: node) {
      process.executableURL = URL(fileURLWithPath: node)
      process.arguments = ["--import", "tsx", "scripts/app.ts", "--no-open"]
    } else {
      // Fall back to the login shell's PATH when the node used at build time is gone.
      process.executableURL = URL(fileURLWithPath: "/bin/zsh")
      process.arguments = ["-lc", "exec node --import tsx scripts/app.ts --no-open"]
    }
    let pipe = Pipe()
    process.standardOutput = pipe
    process.standardError = pipe
    pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      guard !data.isEmpty, let text = String(data: data, encoding: .utf8) else { return }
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
      for prefix in ["Karva is ready: ", "Karva is already running: "] where line.hasPrefix(prefix) {
        if let url = URL(string: String(line.dropFirst(prefix.count))) { workspaceURL = url; openWorkspace() }
      }
    }
  }

  private func serverEnded(_ status: Int32) {
    server = nil
    if quitting { return NSApp.reply(toApplicationShouldTerminate: true) }
    // Exit 0 without our own server means another Karva was already running and was reopened.
    if status == 0 { return NSApp.terminate(nil) }
    fail("Karva stopped unexpectedly.\n\n" + recentOutput.suffix(6).joined(separator: "\n"))
  }

  private func openWorkspace() {
    if let url = workspaceURL { NSWorkspace.shared.open(url) }
  }

  private func fail(_ message: String) {
    let alert = NSAlert()
    alert.messageText = "Karva"
    alert.informativeText = message
    alert.alertStyle = .warning
    alert.runModal()
    NSApp.terminate(nil)
  }

  private func buildMenu() {
    let main = NSMenu()
    let appItem = NSMenuItem()
    let appMenu = NSMenu()
    appMenu.addItem(withTitle: "Open Karva", action: #selector(openFromMenu), keyEquivalent: "o").target = self
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Quit Karva", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    appItem.submenu = appMenu
    main.addItem(appItem)
    NSApp.mainMenu = main
  }

  @objc private func openFromMenu() { openWorkspace() }

  func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
    let menu = NSMenu()
    menu.addItem(withTitle: "Open Karva", action: #selector(openFromMenu), keyEquivalent: "").target = self
    return menu
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    openWorkspace()
    return false
  }

  func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
    guard let server, server.isRunning else { return .terminateNow }
    quitting = true
    server.interrupt() // SIGINT: scripts/app.ts closes the server and releases its lock.
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
      guard let self, self.server?.isRunning == true else { return }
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
