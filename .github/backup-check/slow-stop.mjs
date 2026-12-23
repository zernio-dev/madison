// Loaded by the scheduler in one step of the backup check (slow-stop.yaml). After its stop signal it ends 5 seconds late, as
// with a run in flight: the stop then takes as long as a real one can.
const exit = process.exit.bind(process);
process.once('SIGTERM', () => {
  process.exit = (code) => setTimeout(() => exit(code), 5000);
});
