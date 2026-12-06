/* Runs the photo reader off the main thread so the page stays responsive. */
importScripts('omr.js');
self.onmessage = function (ev) {
  try {
    const res = self.OMR.read(ev.data.images, { title: ev.data.title, onProgress: f => self.postMessage({ progress: f }) });
    self.postMessage({ result: res ? { abc: res.abc, info: res.info, metre: res.metre, key: res.key } : null });
  } catch (e) { self.postMessage({ error: String(e && e.message || e) }); }
};
