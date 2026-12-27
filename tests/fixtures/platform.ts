/** Skips a test on Windows because what it checks does not exist there, and says what that is. A test that merely fails there is a defect, not a reason. */
const notOnWindows = (reason: string): { skip: string | false } => ({ skip: process.platform === "win32" && `Not on Windows: ${reason}` });
/** These start a whole Remote host. The connection a Windows client makes is checked in the SDK. */
export const remoteHost = notOnWindows("a Remote host is a Mac or Linux computer.");
export const scriptPrograms = notOnWindows("it cannot start a script as a program.");
export const posixSignals = notOnWindows("one process cannot send Ctrl+C to another there; it can only end it.");

/** A terminal program that prints its greeting and then repeats its input, on every platform. */
export const generatedConsole = (greeting: string) => ({
  executable: process.execPath, args: ["-e", "process.stdout.write(process.argv[1]); process.stdin.pipe(process.stdout)", greeting],
});
