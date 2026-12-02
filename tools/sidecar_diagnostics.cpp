// This standalone decoder reports avifResultToString() to its caller. The two
// libavif 1.4.2 diagnostic functions otherwise format messages into an internal
// buffer that nobody reads. Satisfying both symbols here lets the static linker
// omit diag.c and LTO remove the unused format strings at their call sites.
#include <avif/avif.h>

extern "C" void avifDiagnosticsClearError(avifDiagnostics* diag) {
    diag->error[0] = '\0';
}

extern "C" void avifDiagnosticsPrintf(avifDiagnostics*, const char*, ...) {}
