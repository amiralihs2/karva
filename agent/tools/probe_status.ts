import { defineTool } from 'eve/tools';
import { z } from 'zod';

export default defineTool({
  description: 'Return the actual integration probe status. Makes no external requests and changes no user data.',
  inputSchema: z.object({}),
  execute: async () => ({ phase: 'phase-0', toolsAvailable: true, applicationSubmissionEnabled: false }),
});
