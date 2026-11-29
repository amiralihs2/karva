import { timingSafeEqual } from 'node:crypto';
import { eveChannel } from 'eve/channels/eve';

export default eveChannel({
  auth: async request => {
    const url = new URL(request.url);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return null;
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return null;
    const expected = process.env.JOB_AGENT_LOCAL_TOKEN;
    const received = request.headers.get('authorization')?.replace(/^Bearer /, '');
    if (!expected || !received) return null;
    const a = Buffer.from(expected), b = Buffer.from(received);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { authenticator: 'local-probe', principalId: 'local-owner', principalType: 'service' as const, attributes: {} };
  },
});
