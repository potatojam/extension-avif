// Simulate a browser that implements image APIs but rejects actual AVIF data.
// Limit these changes to AVIF so Defold can still render the splash screen.
function rejectBrowserAvif(artworkOnly) {
    const reject = blob => blob?.type === 'image/avif' && (!artworkOnly || blob.size > 512);
    const bitmap = window.createImageBitmap;
    if (bitmap) window.createImageBitmap = function(image, ...args) {
        if (reject(image)) return Promise.reject(new Error('Unsupported AVIF'));
        return bitmap.call(window, image, ...args);
    };
    const makeURL = URL.createObjectURL;
    URL.createObjectURL = function(blob) {
        return makeURL.call(URL, reject(blob) ? new Blob([]) : blob);
    };
}

module.exports = { rejectBrowserAvif };
