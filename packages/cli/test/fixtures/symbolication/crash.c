/*
 * Source of libcrash.so, the native fixture of test/e2e/symbolication.test.ts.
 * Rebuild with: gcc -g -O0 -shared -fPIC -o libcrash.so crash.c
 * and update the addresses in the test (nm libcrash.so).
 */

int crash_here(int value) {
  volatile int *null_pointer = 0;
  *null_pointer = value;
  return value;
}

int call_crash(int value) {
  return crash_here(value + 1);
}
