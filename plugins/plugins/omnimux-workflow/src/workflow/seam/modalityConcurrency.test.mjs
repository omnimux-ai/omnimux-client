/**
 * Per-modality concurrency pools, submit decoupling, bounded 429 retry/backoff
 * (releasing semaphore before sleep), abort cleanup, and configurable max_parallel
 * tests (#567).
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Writable } from 'node:stream';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import fc from 'fast-check';

const host = await import('../../../dist/index.js');

const PREFIX = '/omnimux-workflow';

class FakeRes extends Writable {
  constructor() {
    super();
    this.state = { status: 0, headers: {}, body: '' };
  }
  writeHead(status, headers) {
    this.state.status = status;
    this.state.headers = headers ?? {};
    return this;
  }
  _write(chunk, _enc, cb) {
    this.state.body += chunk.toString();
    cb();
  }
  end(text) {
    if (typeof text === 'string') this.state.body += text;
    super.end();
    return this;
  }
}

function fakeReq({ method = 'GET', url = '/', body = undefined }) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
  return {
    method,
    url,
    headers: { origin: 'http://localhost:3000' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk;
    },
  };
}

function makeCatalog() {
  return {
    source: 'omnimux',
    fingerprint: 'test-catalog',
    models: [
      ['gemini-3.8-flash', 'text', 'chat'],
      ['gpt-image-2.5', 'image', 'text_to_image'],
      ['seedance-2-5', 'video', 'text_to_video'],
      ['seed-audio-1.0', 'audio', 'text_to_speech'],
    ].map(([id, type, operation]) => ({
      id,
      label: id,
      operations: [{
        id: operation,
        listed: true,
        output: { type },
        inputs: [{ slot: 'prompt', type: 'text', role: 'prompt', source: 'node_field', min: 1, max: 1 }],
      }],
    })),
    defaults: {
      text: 'gemini-3.8-flash',
      image: 'gpt-image-2.5',
      video: 'seedance-2-5',
      audio: 'seed-audio-1.0',
    },
    text: [{ id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' }],
    image: [{ id: 'gpt-image-2.5', label: 'GPT Image 2.5' }],
    video: [{ id: 'seedance-2-5', label: 'Seedance 2.5' }],
    audio: [{ id: 'seed-audio-1.0', label: 'Seed Audio 1.0' }],
  };
}

const OPERATION_BY_CAP = {
  text: 'chat',
  image: 'text_to_image',
  video: 'text_to_video',
  audio: 'text_to_speech',
};

const MODEL_BY_CAP = {
  text: 'gemini-3.8-flash',
  image: 'gpt-image-2.5',
  video: 'seedance-2-5',
  audio: 'seed-audio-1.0',
};

function makeHarness(seamOpts = {}) {
  const active = { submit: 0, image: 0, video: 0, audio: 0, text: 0, total: 0 };
  const peak = { submit: 0, image: 0, video: 0, audio: 0, text: 0, total: 0 };
  const calls = { submit: 0, image: 0, video: 0, audio: 0, text: 0 };
  let taskSeq = 0;

  const customHandlers = seamOpts.handlers ?? {};

  function trackMedia(capability) {
    return {
      async execute(req) {
        active.total += 1;
        peak.total = Math.max(peak.total, active.total);
        try {
          if (req.taskId) {
            active[capability] += 1;
            peak[capability] = Math.max(peak[capability], active[capability]);
            calls[capability] += 1;
            try {
              if (customHandlers[capability]?.poll) {
                return await customHandlers[capability].poll(req);
              }
              await new Promise((r) => setTimeout(r, seamOpts.pollMs?.[capability] ?? 15));
              mkdirSync(dirname(req.dest), { recursive: true });
              writeFileSync(req.dest, `data-${capability}-${req.taskId}`);
              return {
                mode: 'live',
                taskId: req.taskId,
                url: `https://cdn.test/${capability}/${req.taskId}`,
                mimeType: `${capability}/${capability === 'image' ? 'png' : capability === 'video' ? 'mp4' : 'mpeg'}`,
              };
            } finally {
              active[capability] -= 1;
            }
          }

          active.submit += 1;
          peak.submit = Math.max(peak.submit, active.submit);
          calls.submit += 1;
          try {
            if (customHandlers[capability]?.submit) {
              return await customHandlers[capability].submit(req);
            }
            await new Promise((r) => setTimeout(r, seamOpts.submitMs ?? 2));
            taskSeq += 1;
            return { mode: 'submitted', taskId: `task_${capability}_${taskSeq}`, url: null };
          } finally {
            active.submit -= 1;
          }
        } finally {
          active.total -= 1;
        }
      },
    };
  }

  const textComplete = {
    async execute(req) {
      active.total += 1;
      peak.total = Math.max(peak.total, active.total);
      active.text += 1;
      peak.text = Math.max(peak.text, active.text);
      calls.text += 1;
      try {
        if (customHandlers.text) return await customHandlers.text(req);
        await new Promise((r) => setTimeout(r, seamOpts.pollMs?.text ?? 15));
        return { mode: 'live', model: req.model, text: `ok:${req.prompt}` };
      } finally {
        active.text -= 1;
        active.total -= 1;
      }
    },
  };

  const catalog = makeCatalog();
  const seams = {
    videoGenerate: trackMedia('video'),
    imageGenerate: trackMedia('image'),
    audioGenerate: trackMedia('audio'),
    textComplete,
    modelCatalog: { list: () => catalog },
  };
  const client = host.createOmnimuxSeamClient({
    getSeam: (name) => seams[name],
    ...seamOpts.clientOptions,
  });

  return { client, active, peak, calls };
}

test('per-modality concurrency pools keep slow video polls from starving image, audio, text, or submits (#567)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-modality-pools-'));
  try {
    let releaseVideos;
    const videoGate = new Promise((resolve) => {
      releaseVideos = resolve;
    });
    let videoPollCount = 0;
    let fourVideosEntered;
    const fourVideosReady = new Promise((resolve) => {
      fourVideosEntered = resolve;
    });

    const h = makeHarness({
      pollMs: { image: 35, audio: 35, text: 35 },
      handlers: {
        video: {
          async poll(req) {
            videoPollCount += 1;
            if (videoPollCount === 4) fourVideosEntered();
            await videoGate;
            mkdirSync(dirname(req.dest), { recursive: true });
            writeFileSync(req.dest, `vid-${req.taskId}`);
            return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType: 'video/mp4' };
          },
        },
      },
    });

    // Submit 5 video jobs; only 4 may poll simultaneously due to video pool limit=4.
    const videoSubmits = await Promise.all(
      Array.from({ length: 5 }, (_, i) => h.client.submit({
        capability: 'video',
        model: MODEL_BY_CAP.video,
        operation: OPERATION_BY_CAP.video,
        prompt: `v${i}`,
        dest: join(dir, `v-${i}.mp4`),
      })),
    );
    const videoWaits = videoSubmits.map((sub, i) => h.client.awaitTask(sub.taskId, join(dir, `v-${i}.mp4`)));
    await fourVideosReady;
    assert.equal(h.active.video, 4, 'video pool must allow 4 concurrent polls and queue the 5th');

    // While all 4 video slots are saturated, image submit + 8 image polls, 6 audio polls, and 8 text calls proceed freely.
    const imageSubmits = await Promise.all(
      Array.from({ length: 8 }, (_, i) => h.client.submit({
        capability: 'image',
        model: MODEL_BY_CAP.image,
        operation: OPERATION_BY_CAP.image,
        prompt: `img${i}`,
        dest: join(dir, `img-${i}.png`),
      })),
    );
    const audioSubmits = await Promise.all(
      Array.from({ length: 6 }, (_, i) => h.client.submit({
        capability: 'audio',
        model: MODEL_BY_CAP.audio,
        operation: OPERATION_BY_CAP.audio,
        prompt: `aud${i}`,
        dest: join(dir, `aud-${i}.mp3`),
      })),
    );
    const textSubmits = await Promise.all(
      Array.from({ length: 8 }, (_, i) => h.client.submit({
        capability: 'text',
        model: MODEL_BY_CAP.text,
        operation: OPERATION_BY_CAP.text,
        prompt: `txt${i}`,
        dest: join(dir, `txt-${i}.txt`),
      })),
    );

    const [imgRes, audRes, txtRes] = await Promise.all([
      Promise.all(imageSubmits.map((sub, i) => h.client.awaitTask(sub.taskId, join(dir, `img-${i}.png`)))),
      Promise.all(audioSubmits.map((sub, i) => h.client.awaitTask(sub.taskId, join(dir, `aud-${i}.mp3`)))),
      Promise.all(textSubmits.map((sub, i) => h.client.awaitTask(sub.taskId, join(dir, `txt-${i}.txt`)))),
    ]);

    assert.equal(imgRes.length, 8);
    assert.equal(audRes.length, 6);
    assert.equal(txtRes.length, 8);

    // Unblock held videos now that all other modalities already finished.
    releaseVideos();
    const vidRes = await Promise.all(videoWaits);
    assert.equal(vidRes.length, 5);

    assert.ok(h.peak.video <= 4 && h.peak.video === 4, `video peak expected 4, got ${h.peak.video}`);
    assert.ok(h.peak.image >= 5 && h.peak.image <= 6, `image peak expected in [5..6], got ${h.peak.image}`);
    assert.ok(h.peak.audio >= 3 && h.peak.audio <= 4, `audio peak expected in [3..4], got ${h.peak.audio}`);
    assert.ok(h.peak.text >= 5 && h.peak.text <= 6, `text peak expected in [5..6], got ${h.peak.text}`);
    assert.ok(h.peak.submit >= 4 && h.peak.submit <= 6, `submit peak expected in [4..6], got ${h.peak.submit}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pool property: any supported short-modality batch completes while video polls are held at their limit (#567)', async () => {
  const scenarios = fc.record({
    heldVideos: fc.integer({ min: 4, max: 7 }),
    shortModalities: fc.array(fc.constantFrom('image', 'audio', 'text'), { minLength: 1, maxLength: 6 }),
  });

  await fc.assert(fc.asyncProperty(scenarios, async ({ heldVideos, shortModalities }) => {
    const dir = mkdtempSync(join(tmpdir(), 'workflow-pool-property-'));
    const videoGate = Promise.withResolvers();
    const pending = [];
    const completed = new Map();
    let nextTask = 0;
    const media = (capability, mimeType) => ({
      async submit() {
        nextTask += 1;
        return { mode: 'submitted', taskId: `test-${capability}-${nextTask}` };
      },
      async poll(req) {
        if (capability === 'video') await videoGate.promise;
        writeFileSync(req.dest, req.taskId);
        return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType };
      },
    });
    const h = makeHarness({
      clientOptions: { env: {} },
      handlers: {
        video: media('video', 'video/mp4'),
        image: media('image', 'image/png'),
        audio: media('audio', 'audio/mpeg'),
        text: async ({ prompt }) => ({ mode: 'live', text: prompt }),
      },
    });
    const extensions = new Map([['video', 'mp4'], ['audio', 'mp3'], ['text', 'txt'], ['image', 'png']]);
    const models = new Map(Object.entries(MODEL_BY_CAP));
    const operations = new Map(Object.entries(OPERATION_BY_CAP));
    const submit = (capability, index) => {
      const dest = join(dir, `${capability}-${index}.${extensions.get(capability)}`);
      return h.client.submit({
        capability,
        model: models.get(capability),
        operation: operations.get(capability),
        prompt: `${capability} ${index}`,
        dest,
      }).then(task => h.client.awaitTask(task.taskId, dest));
    };
    const observe = (task) => {
      task.catch(() => {});
      pending.push(task);
    };

    try {
      for (let index = 0; index < heldVideos; index += 1) observe(submit('video', index));
      await nextTurn();
      for (const [index, capability] of shortModalities.entries()) {
        observe(submit(capability, index).then(result => {
          completed.set(index, result.type);
        }));
      }
      await nextTurn();
      const results = shortModalities.map((_, index) => completed.get(index));
      assert.deepEqual(results, shortModalities, 'short jobs must settle before the video gate is released');
      assert.equal(h.active.video, 4, 'video polling is saturated');
    } finally {
      videoGate.resolve();
      await Promise.allSettled(pending);
      rmSync(dir, { recursive: true, force: true });
    }
  }), {
    seed: 567,
    numRuns: 20,
    examples: [[{ heldVideos: 5, shortModalities: ['image', 'audio', 'text'] }]],
  });
});

test('explicit maxConcurrency and env overrides control global vs per-modality limits (#567)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-modality-env-'));
  try {
    // 1. OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY forces a single global override pool across modalities
    const globalH = makeHarness({
      pollMs: { image: 40, video: 40 },
      clientOptions: { env: { OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY: '2' } },
    });
    const subs = await Promise.all([
      globalH.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'i1', dest: join(dir, 'gi1.png') }),
      globalH.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'i2', dest: join(dir, 'gi2.png') }),
      globalH.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: 'v1', dest: join(dir, 'gv1.mp4') }),
      globalH.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: 'v2', dest: join(dir, 'gv2.mp4') }),
    ]);
    await Promise.all(subs.map((s, i) => globalH.client.awaitTask(s.taskId, join(dir, `g-${i}.bin`))));
    assert.equal(globalH.peak.total, 2, `global override cap=2 must limit total simultaneous seam calls to 2, saw ${globalH.peak.total}`);

    // Explicit maxConcurrency option overrides env cleanly
    const optH = makeHarness({
      pollMs: { image: 40, video: 40 },
      clientOptions: { maxConcurrency: 2, env: { OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY: '5' } },
    });
    const optSubs = await Promise.all([
      optH.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'oi1', dest: join(dir, 'oi1.png') }),
      optH.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'oi2', dest: join(dir, 'oi2.png') }),
      optH.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: 'ov1', dest: join(dir, 'ov1.mp4') }),
      optH.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: 'ov2', dest: join(dir, 'ov2.mp4') }),
    ]);
    await Promise.all(optSubs.map((s, i) => optH.client.awaitTask(s.taskId, join(dir, `opt-${i}.bin`))));
    assert.equal(optH.peak.total, 2, `explicit maxConcurrency=2 must cap combined simultaneous calls at 2, saw ${optH.peak.total}`);

    // 2. Per-modality env override caps image cleanly without changing video=4
    const modH = makeHarness({
      pollMs: { image: 35, video: 35 },
      clientOptions: { env: { OMNIMUX_WORKFLOW_MAX_SEAM_CONCURRENCY_IMAGE: '2' } },
    });
    const imgSubs = await Promise.all(
      Array.from({ length: 4 }, (_, i) => modH.client.submit({
        capability: 'image',
        model: MODEL_BY_CAP.image,
        operation: OPERATION_BY_CAP.image,
        prompt: `mi-${i}`,
        dest: join(dir, `mi-${i}.png`),
      })),
    );
    await Promise.all(imgSubs.map((s, i) => modH.client.awaitTask(s.taskId, join(dir, `mi-${i}.png`))));
    assert.equal(modH.peak.image, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bounded 429 retry honors Retry-After, frees semaphore BEFORE sleep, caps at 3 retries, and respects AbortSignal (#567)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-429-retry-'));
  try {
    // Part A: Semaphore with limit=1 must be released BEFORE sleep so task B completes while task A sleeps on 429
    let releaseBackoff;
    const backoffGate = new Promise((resolve) => {
      releaseBackoff = resolve;
    });
    let enteredSleep;
    const sleepEntered = new Promise((resolve) => {
      enteredSleep = resolve;
    });
    const recordedDelays = [];
    let imageAttempts = 0;

    const hA = makeHarness({
      handlers: {
        image: {
          async poll(req) {
            imageAttempts += 1;
            if (imageAttempts === 1) {
              const err = new Error('Too Many Requests');
              err.status = 429;
              err.retryAfter = '2';
              throw err;
            }
            mkdirSync(dirname(req.dest), { recursive: true });
            writeFileSync(req.dest, `ok-${req.prompt ?? req.taskId}`);
            return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType: 'image/png' };
          },
        },
      },
      clientOptions: {
        modalityConcurrency: { image: 1 },
        maxRetryDelayMs: 5000,
        async sleep(ms) {
          recordedDelays.push(ms);
          enteredSleep();
          await backoffGate;
        },
      },
    });

    const subA = await hA.client.submit({
      capability: 'image',
      model: MODEL_BY_CAP.image,
      operation: OPERATION_BY_CAP.image,
      prompt: 'A',
      dest: join(dir, 'a.png'),
    });
    const subB = await hA.client.submit({
      capability: 'image',
      model: MODEL_BY_CAP.image,
      operation: OPERATION_BY_CAP.image,
      prompt: 'B',
      dest: join(dir, 'b.png'),
    });

    const waitA = hA.client.awaitTask(subA.taskId, join(dir, 'a.png'));
    await sleepEntered;
    assert.deepEqual(recordedDelays, [2000], 'Retry-After "2" must parse to 2000ms');

    // Now task B enters image pool (capacity=1) WHILE task A is still sleeping in 429 backoff
    const resB = await hA.client.awaitTask(subB.taskId, join(dir, 'b.png'));
    assert.equal(resB.type, 'image');

    releaseBackoff();
    const resA = await waitA;
    assert.equal(resA.type, 'image');
    assert.equal(imageAttempts, 3);

    // Part B: 429 stops after max 3 retries (4 attempts total), and HTTP 500/400 never retries
    let fail429Calls = 0;
    let fail500Calls = 0;
    const sleepDelaysB = [];
    const hB = makeHarness({
      handlers: {
        image: {
          async poll() {
            fail429Calls += 1;
            const err = Object.assign(new Error('Rate limit'), { statusCode: 429 });
            throw err;
          },
        },
        audio: {
          async poll() {
            fail500Calls += 1;
            const err = Object.assign(new Error('Internal error'), { status: 500 });
            throw err;
          },
        },
      },
      clientOptions: {
        baseRetryDelayMs: 10,
        maxRetryDelayMs: 100,
        async sleep(ms) {
          sleepDelaysB.push(ms);
        },
      },
    });
    const s429 = await hB.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: '429', dest: join(dir, '429.png') });
    await assert.rejects(() => hB.client.awaitTask(s429.taskId, join(dir, '429.png')), (e) => e instanceof host.SeamGatewayError);
    assert.equal(fail429Calls, 4, 'initial attempt + 3 retries = 4 total attempts');
    assert.equal(sleepDelaysB.length, 3);

    const s500 = await hB.client.submit({ capability: 'audio', model: MODEL_BY_CAP.audio, operation: OPERATION_BY_CAP.audio, prompt: '500', dest: join(dir, '500.mp3') });
    await assert.rejects(() => hB.client.awaitTask(s500.taskId, join(dir, '500.mp3')), (e) => e instanceof host.SeamGatewayError);
    assert.equal(fail500Calls, 1, 'non-429 error must fail immediately without retry');

    // quota-exceeded with HTTP 429 must NOT retry (hard quota exhaustion)
    let quotaCalls = 0;
    const hQuota = makeHarness({
      handlers: {
        image: {
          async poll() {
            quotaCalls += 1;
            throw Object.assign(new Error('Quota exhausted'), { code: 'quota-exceeded', status: 429, retryAfter: '1' });
          },
        },
      },
      clientOptions: { async sleep() {} },
    });
    const sq = await hQuota.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'q', dest: join(dir, 'q.png') });
    await assert.rejects(() => hQuota.client.awaitTask(sq.taskId, join(dir, 'q.png')), (e) => e instanceof host.SeamGatewayError && e.code === 'quota-exceeded');
    assert.equal(quotaCalls, 1, 'quota-exceeded must fail fast without backoff retries');

    // HTTP-date Retry-After header parsing + AbortSignal interrupting 429 backoff sleep
    const httpDateDelays = [];
    let dateAttempts = 0;
    const futureDate = new Date(Date.now() + 2000).toUTCString();
    const hDate = makeHarness({
      handlers: {
        image: {
          async poll(req) {
            dateAttempts += 1;
            if (dateAttempts === 1) {
              throw Object.assign(new Error('429'), { status: 429, headers: { 'Retry-After': futureDate } });
            }
            mkdirSync(dirname(req.dest), { recursive: true });
            writeFileSync(req.dest, 'date-ok');
            return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType: 'image/png' };
          },
        },
      },
      clientOptions: {
        maxRetryDelayMs: 5000,
        async sleep(ms, sig) {
          httpDateDelays.push(ms);
          if (sig?.aborted) throw sig.reason;
        },
      },
    });
    const sd = await hDate.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'date', dest: join(dir, 'date.png') });
    await hDate.client.awaitTask(sd.taskId, join(dir, 'date.png'));
    assert.equal(dateAttempts, 2);
    assert.ok(httpDateDelays[0] > 0 && httpDateDelays[0] <= 5000, `expected bounded HTTP-date delay in (0..5000], got ${httpDateDelays[0]}`);

    let sleepAbortAttempts = 0;
    let enteredRetrySleep;
    const onRetrySleep = new Promise((r) => {
      enteredRetrySleep = r;
    });
    const hSleepAbort = makeHarness({
      handlers: {
        image: {
          async poll() {
            sleepAbortAttempts += 1;
            throw Object.assign(new Error('429'), { status: 429, retryAfter: '10' });
          },
        },
      },
      clientOptions: {
        maxRetryDelayMs: 15_000,
        async sleep(ms, sig) {
          enteredRetrySleep();
          await new Promise((resolve, reject) => {
            const t = setTimeout(resolve, ms);
            sig?.addEventListener('abort', () => { clearTimeout(t); reject(sig.reason); }, { once: true });
          });
        },
      },
    });
    const ssa = await hSleepAbort.client.submit({ capability: 'image', model: MODEL_BY_CAP.image, operation: OPERATION_BY_CAP.image, prompt: 'sa', dest: join(dir, 'sa.png') });
    const acSleep = new AbortController();
    const sleepAbortPromise = hSleepAbort.client.awaitTask(ssa.taskId, join(dir, 'sa.png'), acSleep.signal);
    await onRetrySleep;
    acSleep.abort(new Error('abort-during-sleep'));
    await assert.rejects(() => sleepAbortPromise, (e) => e instanceof host.SeamGatewayError);
    assert.equal(sleepAbortAttempts, 1, 'aborting during 429 sleep must stop further retries');

    // Part C: Aborting a queued waiter releases zero leaked slots
    let releaseHold;
    const hold = new Promise((r) => {
      releaseHold = r;
    });
    let holdEntered;
    const onHold = new Promise((r) => {
      holdEntered = r;
    });
    let cAttempts = 0;
    const hC = makeHarness({
      handlers: {
        video: {
          async poll(req) {
            cAttempts += 1;
            if (cAttempts === 1) {
              holdEntered();
              await hold;
            }
            mkdirSync(dirname(req.dest), { recursive: true });
            writeFileSync(req.dest, 'ok');
            return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType: 'video/mp4' };
          },
        },
      },
      clientOptions: {
        modalityConcurrency: { video: 1 },
        baseRetryDelayMs: 5000,
      },
    });
    const sv1 = await hC.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: '1', dest: join(dir, 'v1.mp4') });
    const sv2 = await hC.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: '2', dest: join(dir, 'v2.mp4') });
    const sv3 = await hC.client.submit({ capability: 'video', model: MODEL_BY_CAP.video, operation: OPERATION_BY_CAP.video, prompt: '3', dest: join(dir, 'v3.mp4') });

    const p1 = hC.client.awaitTask(sv1.taskId, join(dir, 'v1.mp4'));
    await onHold;
    const ac = new AbortController();
    const p2 = hC.client.awaitTask(sv2.taskId, join(dir, 'v2.mp4'), ac.signal);
    ac.abort(new Error('stop-queued'));
    await assert.rejects(() => p2, (e) => e instanceof host.SeamGatewayError);
    releaseHold();
    await p1;
    // Waiter 3 still succeeds without leaked slot
    const r3 = await hC.client.awaitTask(sv3.taskId, join(dir, 'v3.mp4'));
    assert.equal(r3.type, 'video');

    // ReconcileTask respects modality pool & 429 backoff
    let recAttempts = 0;
    const hRec = makeHarness({
      handlers: {
        video: {
          async poll(req) {
            recAttempts += 1;
            if (recAttempts === 1) {
              throw Object.assign(new Error('429'), { status: 429, headers: { 'retry-after': '0' } });
            }
            mkdirSync(dirname(req.dest), { recursive: true });
            writeFileSync(req.dest, 'rec');
            return { mode: 'live', taskId: req.taskId, url: req.dest, mimeType: 'video/mp4' };
          },
        },
      },
      clientOptions: { async sleep() {} },
    });
    const reconciled = await hRec.client.reconcileTask(
      { taskId: 'old-task', capability: 'video', submittedAt: Date.now() },
      join(dir, 'rec.mp4'),
    );
    assert.equal(reconciled.type, 'video');
    assert.equal(recAttempts, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('workflow_create, workflow_run, and POST /executions enforce maxParallel=4 default and integer 1..16 overrides (#567)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-max-parallel-'));
  let dispose;
  try {
    const libraryRoot = join(dir, 'library');
    mkdirSync(libraryRoot, { recursive: true });
    const captured = { handler: null };
    const tools = [];
    const ctx = {
      webServer: {
        register(route) {
          captured.handler = route.handler;
          return () => {};
        },
      },
      get(name) {
        if (name === 'connection') return { requestRejection: () => undefined };
        return undefined;
      },
      tools: {
        register(t) {
          tools.push(t);
          return () => {};
        },
      },
      systemPrompt: { section: () => () => {} },
    };
    dispose = host.mountWorkflowHost(ctx, {
      paths: {
        root: dir,
        workspacesDir: join(dir, 'workspaces'),
        executionsDir: join(dir, 'executions'),
        mediaDir: join(dir, 'media'),
      },
      libraryRoot,
      gateway: host.createMockGateway({ minLatencyMs: 5, maxLatencyMs: 10 }),
    });

    const call = async (method, url, body) => {
      const res = new FakeRes();
      await captured.handler(fakeReq({ method, url, body }), res);
      return { status: res.state.status, body: JSON.parse(res.state.body || 'null') };
    };
    const tool = (name) => tools.find((t) => t.name === name);

    // 1. workflow_create default=4 & valid/invalid max_parallel
    const wsDefault = await tool('workflow_create').execute({ name: 'Default Four' });
    assert.equal(wsDefault.workspace.settings.maxParallel, 4);

    const wsEight = await tool('workflow_create').execute({ name: 'Custom Eight', max_parallel: 8 });
    assert.equal(wsEight.workspace.settings.maxParallel, 8);

    for (const bad of [0, -1, 17, 2.5, '4', null]) {
      const badCreate = await tool('workflow_create').execute({ name: 'Bad', max_parallel: bad });
      assert.equal(badCreate.error, 'invalid-args', `workflow_create must reject max_parallel=${JSON.stringify(bad)}`);
    }

    // Seed 4 parallel ready text nodes directly via PUT matching execution contract
    const put = await call('PUT', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}`, {
      expectedVersion: 0,
      nodes: ['T1', 'T2', 'T3', 'T4'].map((id, idx) => ({
        id,
        type: 'material',
        position: { x: idx * 240, y: 100 },
        data: { label: id, materialType: 'text', selectedTool: 'text-to-text', prompt: `prompt-${id}`, status: 'ready' },
      })),
      edges: [],
    });
    assert.equal(put.status, 200);

    // 2. workflow_run defaults to 4, accepts max_parallel override without mutating workspace settings, rejects invalid or with execution_id
    const runDefault = await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, wait: false });
    assert.equal(runDefault.maxParallel, 4);

    const runOverride = await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, max_parallel: 6, wait: false });
    assert.equal(runOverride.maxParallel, 6);
    const snapAfter = await tool('workflow_snapshot').execute({ workspace_id: wsDefault.workspace.id });
    assert.equal(snapAfter.summary.settings.maxParallel, 4, 'per-run override must not mutate workspace settings');

    const badCombined = await tool('workflow_run').execute({
      workspace_id: wsDefault.workspace.id,
      execution_id: runOverride.executionId,
      max_parallel: 5,
    });
    assert.equal(badCombined.error, 'invalid-args');

    for (const bad of [0, 17, 3.2, '6', false]) {
      const badRun = await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, max_parallel: bad });
      assert.equal(badRun.error, 'invalid-args', `workflow_run must reject max_parallel=${JSON.stringify(bad)}`);
    }

    // Wait for wait=false background runs to settle cleanly before verifying synchronous completions
    await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, execution_id: runDefault.executionId, wait: true, timeout_ms: 5000 });
    await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, execution_id: runOverride.executionId, wait: true, timeout_ms: 5000 });

    const waitSix = await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, max_parallel: 6, wait: true, timeout_ms: 5000 });
    assert.equal(waitSix.maxParallel, 6);
    assert.equal(waitSix.status, 'completed');

    // 3. POST /workspaces/:id/executions defaults to workspace maxParallel (4), accepts maxParallel/max_parallel (1..16), rejects invalid & conflicting
    const httpDefault = await call('POST', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}/executions`, { mode: 'full' });
    assert.equal(httpDefault.status, 200);
    assert.equal(httpDefault.body.execution.maxParallel, 4);

    const httpCamel = await call('POST', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}/executions`, { mode: 'full', maxParallel: 12 });
    assert.equal(httpCamel.status, 200);
    assert.equal(httpCamel.body.execution.maxParallel, 12);

    const httpSnake = await call('POST', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}/executions`, { mode: 'full', max_parallel: 5 });
    assert.equal(httpSnake.status, 200);
    assert.equal(httpSnake.body.execution.maxParallel, 5);

    for (const id of [httpDefault.body.execution.id, httpCamel.body.execution.id, httpSnake.body.execution.id]) {
      await tool('workflow_run').execute({ workspace_id: wsDefault.workspace.id, execution_id: id, wait: true, timeout_ms: 5000 });
    }

    for (const bad of [0, 17, 1.5, '8']) {
      const badHttp = await call('POST', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}/executions`, { mode: 'full', maxParallel: bad });
      assert.equal(badHttp.status, 400);
      assert.equal(badHttp.body.error, 'invalid-max-parallel');
    }
    const conflictHttp = await call('POST', `${PREFIX}/api/workspaces/${wsDefault.workspace.id}/executions`, { mode: 'full', maxParallel: 4, max_parallel: 6 });
    assert.equal(conflictHttp.status, 400);
    assert.equal(conflictHttp.body.error, 'invalid-max-parallel');
  } finally {
    dispose?.();
    rmSync(dir, { recursive: true, force: true });
  }
});
