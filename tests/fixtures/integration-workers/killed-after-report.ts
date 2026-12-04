// Global setup for one lifecycle case: once every test has passed and the reports are written, the
// worker's own Vitest is killed, as an out-of-memory kill at the very end would. Its report says
// everything passed; only its exit status can fail the run.
export default function setup(): () => void {
  return () => {
    process.kill(process.pid, "SIGKILL");
  };
}
