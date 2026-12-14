import {mkdirSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';
import {digest, write} from './browser.mjs';
import {readJSON} from './serve.mjs';

export const programId = /^[a-f0-9]{12}$/;

export function unpack(file) {
  const content = readJSON(file);
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw Error('Choose a compiled program JSON file.');
  return content.userLabProgram === 1 ? content : {program: content};
}

export function promote(folder, {program, app, profile, job, path}) {
  const id = digest({app: app.name, profile, program, path});
  mkdirSync(folder, {recursive: true, mode: 0o700});
  write(join(folder, id + '.json'), {
    userLabProgram: 1, id, app: app.name, profile: relative(folder, profile),
    scenario: job.scenario, title: job.title, path, program,
  });
  return id;
}

export function listPrograms(folder) {
  let entries;
  try { entries = readdirSync(folder); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return entries.filter(file => programId.test(file.slice(0, -5)) && file.endsWith('.json'))
    .flatMap(file => {
      try {
        const {id, title, app, profile, scenario} = unpack(join(folder, file));
        if (id + '.json' === file && typeof profile === 'string' && typeof title === 'string') {
          return [{id, title, app, profile, scenario}];
        }
      } catch {
        // Ignore invalid files in the library.
      }
      return [];
    });
}
