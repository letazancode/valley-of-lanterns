import { synthesize } from './textureSynthesis.js';

self.onmessage = ({ data: { name } }) => {
  const pixels = synthesize(name);
  const buffers = Object.values(pixels).filter(ArrayBuffer.isView).map((view) => view.buffer);
  self.postMessage(pixels, buffers);
};
