// `npm run selftest` exercises the real pieces on this PC and writes what it saw to ./selftest.
//   --ask="..."        also send one request to the configured brain
//   --stt-wav=path     also transcribe a 16 kHz mono 16-bit WAV with the speech model
const fs = require('fs');
const path = require('path');
const { ipcMain } = require('electron');
const input = require('./input');
const scr = require('./screen');
const tools = require('./tools');

async function run({ ROOT, argValue, toOverlay, toPanel, handleUserText, isRunning, showPanel, quit }) {
  const out = path.join(ROOT, 'selftest');
  fs.mkdirSync(out, { recursive: true });
  const report = {};
  const save = (name, img) => fs.writeFileSync(path.join(out, name), img.toJPEG(85));
  const ctx = { overlay: toOverlay, confirm: async () => false, activity: () => {}, autoShot: false };
  try {
    showPanel(false);
    await input.sleep(900);
    const g = scr.geometry();
    report.geometry = { shot: [g.shotW, g.shotH], phys: [g.physW, g.physH], origin: [g.physX, g.physY], scale: g.scale, dip: [g.dipW, g.dipH] };

    // Drawing, and whether our own UI stays out of Claude's screenshots.
    const cx = Math.round(g.shotW / 2), cy = Math.round(g.shotH / 2);
    await tools.execute('draw', { shapes: [
      { type: 'circle', center: [cx, cy], radius: 60, label: 'Circle with a label' },
      { type: 'arrow', from: [cx - 420, cy - 260], to: [cx - 80, cy - 50] },
      { type: 'box', region: [cx + 160, cy - 200, cx + 460, cy - 90], label: 'Box' },
      { type: 'highlight', region: [cx - 500, cy + 160, cx - 200, cy + 220], color: 'gold' },
      { type: 'text', at: [cx + 120, cy + 140], text: 'A note written on the screen.\nSecond line.' },
      { type: 'path', points: [[cx - 100, cy + 300], [cx, cy + 260], [cx + 100, cy + 300], [cx + 200, cy + 260]], color: '#4aa3e8' },
    ] }, ctx);
    toOverlay({ op: 'glow', on: true });
    toOverlay({ op: 'status', text: 'Self-test' });
    toOverlay({ op: 'say', text: 'This is where Claude writes its replies: on the screen, under the bar.', hold: true });
    await input.sleep(1200);

    const hooks = scr.getCaptureHooks();
    scr.setCaptureHooks({ before: async () => {}, after: async () => {} });
    save('with-ui.jpg', (await scr.screenshot()).image);
    scr.setCaptureHooks(hooks);
    let t = Date.now();
    const clean = await scr.screenshot();
    report.screenshotMs = Date.now() - t;
    report.screenshotKB = Math.round(Buffer.from(clean.block.source.data, 'base64').length / 1024);
    save('what-claude-sees.jpg', clean.image);
    save('zoom.jpg', (await scr.zoom([0, g.shotH - 80, 500, g.shotH])).image);

    // Mouse: move to a known screenshot point and read it back, then put the cursor where it was.
    const before = input.cursor();
    const target = [Math.round(g.shotW * 0.31), Math.round(g.shotH * 0.42)];
    const moved = await tools.execute('mouse_move', { coordinate: target }, ctx);
    const where = await tools.execute('cursor_position', {}, ctx);
    report.mouse = { target, result: moved.content[0].text, readBack: where.content[0].text };
    await input.move(before.x, before.y, { glide: false });
    input.resetTakeover();

    toOverlay({ op: 'clear' }); toOverlay({ op: 'unsay' }); toOverlay({ op: 'glow', on: false }); toOverlay({ op: 'status', text: '' });
    // --voice-wav=path  play a recording through the listener as if it came from the microphone,
    //                   and record what it decides was said (pauses, joining and end words included).
    const vwav = argValue('voice-wav');
    if (vwav) {
      const buf = fs.readFileSync(vwav);
      const dataAt = buf.indexOf('data') + 8;
      const pcm = new Int16Array(buf.buffer, buf.byteOffset + dataAt, Math.floor((buf.length - dataAt) / 2));
      const f32 = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f32[i] = pcm[i] / 32768;
      const t0 = Date.now();
      report.voice = { clipSeconds: Math.round(pcm.length / 1600) / 10, heard: [] };
      const onHeard = (_e, m) => report.voice.heard.push({ atSeconds: Math.round((Date.now() - t0) / 100) / 10, text: m.text });
      ipcMain.on('heard', onHeard);
      const done = new Promise((resolve) => ipcMain.once('selftest-result', (_e, m) => resolve(m.voice)));
      toPanel({ type: 'selftest-voice', pcm: Buffer.from(f32.buffer).toString('base64') });
      report.voice.status = await Promise.race([done, input.sleep(15 * 60 * 1000).then(() => 'timed out')]);
      await input.sleep(7000); // let the last request finish its silence
      ipcMain.removeListener('heard', onHeard);
    }

    const wav = argValue('stt-wav');
    if (wav) {
      const buf = fs.readFileSync(wav);
      const dataAt = buf.indexOf('data') + 8;
      const pcm = new Int16Array(buf.buffer, buf.byteOffset + dataAt, Math.floor((buf.length - dataAt) / 2));
      const f32 = new Float32Array(pcm.length);
      for (let i = 0; i < pcm.length; i++) f32[i] = pcm[i] / 32768;
      const result = new Promise((resolve) => ipcMain.once('selftest-result', (_e, m) => resolve(m.stt)));
      toPanel({ type: 'selftest-stt', pcm: Buffer.from(f32.buffer).toString('base64') });
      report.stt = await Promise.race([result, input.sleep(15 * 60 * 1000).then(() => ({ error: 'timed out' }))]);
    }

    toOverlay({ op: 'clear' });
    const ask = argValue('ask');
    if (ask) {
      report.ask = { prompt: ask };
      const t0 = Date.now();
      await handleUserText(ask, 'typed');
      while (isRunning()) await input.sleep(250);
      report.ask.seconds = Math.round((Date.now() - t0) / 100) / 10;
      await input.sleep(900);
      const h2 = scr.getCaptureHooks();
      scr.setCaptureHooks({ before: async () => {}, after: async () => {} });
      save('after-ask.jpg', (await scr.screenshot()).image);
      scr.setCaptureHooks(h2);
    }
    report.ok = true;
  } catch (err) {
    report.ok = false;
    report.error = String(err && err.stack ? err.stack : err);
  }
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!process.argv.includes('--stay')) { await input.sleep(1500); quit(); }
}

module.exports = { run };
