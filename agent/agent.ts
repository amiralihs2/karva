import { defineAgent, defineDynamic } from 'eve';
import { CredentialStore } from '../src/siwc.ts';
import { siwcModel } from '../src/transport.ts';

const store = new CredentialStore();

export default defineAgent({
  defaultTools: false,
  experimental: { workflow: { retention: 'default' } },
  model: defineDynamic(async () => {
    const credentials = await store.current();
    const model = process.env.JOB_AGENT_MODEL ?? credentials.model;
    if (!model) throw new Error('Run npm run connect and npm run probe:ai before starting the agent.');
    return {
      model: siwcModel(model, store),
      modelContextWindowTokens: 16_000,
      modelOptions: { providerOptions: { openai: { store: false } } },
    };
  }),
  limits: {
    sessionUsage: ({ total }) => total.inputTokens >= 12_000 || total.outputTokens >= 2_000,
    sessionTimeoutMs: 10 * 60_000,
  },
});
