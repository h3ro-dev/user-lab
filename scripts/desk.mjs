import {startDesk} from '../lib/desk.mjs';

const port = Number(process.env.USER_LAB_PORT || 7340);
const desk = await startDesk({port});
console.log('User Lab · '+desk.base);
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => desk.close());
