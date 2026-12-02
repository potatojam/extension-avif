# Only the standalone RGBA decoder uses these flags. In libavif 1.4.2 the
# formatted calls in read.c and codec_dav1d.c write an internal box label and
# a disabled dav1d log respectively. Neither return value is consumed.
set_property(SOURCE src/read.c APPEND PROPERTY COMPILE_DEFINITIONS snprintf=avifSidecarBoxLabel)
set_property(SOURCE src/codec_dav1d.c APPEND PROPERTY COMPILE_DEFINITIONS vsnprintf=avifSidecarCodecLog)

# YUV-to-RGBA is on the per-pixel hot path, particularly for 10-bit 4:2:0.
set_property(SOURCE src/reformat.c APPEND PROPERTY COMPILE_OPTIONS -O2)
