import { restoreSession } from './restore-session.mjs';

const request = restoreSession();
self.onmessage = async ({ data }) => {
  const { sequence } = data;
  try {
    self.postMessage({ sequence, value: await request(data) });
  } catch (error) {
    self.postMessage({ sequence, error: String(error) });
  }
};
