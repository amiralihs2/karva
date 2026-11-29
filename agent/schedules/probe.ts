import { defineSchedule } from 'eve/schedules';
import { writeJson } from '../../src/storage.ts';

export default defineSchedule({
  cron: '* * * * *',
  async run() {
    if (process.env.JOB_AGENT_SCHEDULE_PROBE !== '1') return;
    await writeJson('schedule-probe.json', { tickAt: new Date().toISOString(), kind: 'local-schedule-tick', aiCalled: false });
  },
});
