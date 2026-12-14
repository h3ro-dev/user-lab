import {existsSync} from 'node:fs';
import {serve} from './serve.mjs';

export async function target(app) {
  const meta = {
    product: app.name,
    mode: app.base ? 'test origin' : 'local web build',
    revision: app.revision ?? 'unversioned',
  };
  const config = {meta, origins: app.origins, storageState: app.storageState, timezone: app.timezone};
  if (app.base) return {...config, base: new URL(app.base).origin, close() {}};
  if (app.root && existsSync(app.root)) return {...await serve({root: app.root}), ...config, load: app.load};
  throw Error('The build folder for this profile does not exist.');
}
