// The standalone decoder reports avifResultToString() to its caller. Internal
// diagnostic text is discarded so the linker can drop its formatting code.
#include <avif/avif.h>
#include <stdarg.h>

extern "C" void avifDiagnosticsClearError(avifDiagnostics* diag) {
    diag->error[0] = '\0';
}

extern "C" void avifDiagnosticsPrintf(avifDiagnostics*, const char*, ...) {}

// These two call sites are scoped to specific sources in sidecar.cmake.
extern "C" int avifSidecarBoxLabel(char* out, size_t capacity, const char*, ...) {
    if (capacity) *out = '\0';
    return 0;
}

extern "C" int avifSidecarCodecLog(char* out, size_t capacity, const char*, va_list) {
    if (capacity) *out = '\0';
    return 0;
}
