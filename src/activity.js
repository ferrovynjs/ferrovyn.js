import { FerrovynError } from './errors.js';

export const ActivityType = Object.freeze({
  Playing: 'playing',
  Streaming: 'streaming',
  Listening: 'listening',
  Watching: 'watching',
  Custom: 'custom',
  Competing: 'competing',
});

const TYPES = new Set(Object.values(ActivityType));

export function activityPayload(name, options = {}) {
  if (name == null) return null;
  const type = options.type ?? ActivityType.Playing;
  if (!TYPES.has(type)) {
    throw new FerrovynError({ kind: 'invalid_argument', message: `Unknown activity type: ${type}` });
  }
  const text = String(name ?? '').trim();
  if (!text) throw new FerrovynError({ kind: 'invalid_argument', message: 'An activity needs a name' });
  const activity = { app_id: '', name: text, type };
  if (options.state) activity.state = String(options.state);
  if (type === ActivityType.Streaming) {
    const url = String(options.url ?? '');
    if (!url.startsWith('https://')) {
      throw new FerrovynError({ kind: 'invalid_argument', message: 'Streaming needs an https:// link' });
    }
    activity.url = url;
  }
  return activity;
}
