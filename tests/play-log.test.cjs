const assert = require('node:assert/strict');
const {test} = require('node:test');
const {writeFileSync} = require('node:fs');
const {game} = require('./harness.cjs');

const logKey = 'overdrive2248-gameplay-v1:';
const legacyKey = 'overdrive2248-telemetry-v1';
const uiKey = 'overdrive2248-ui-telemetry-v1';
const json = (app, source) => JSON.parse(app.run(`JSON.stringify(${source})`));
const exported = app => json(app, 'playLog.exportData()');
const current = app => exported(app).runs.find(entry => entry.id === app.run('run.id'));
const events = (app, type) => current(app).events.filter(entry => entry.type === type);
const latest = (app, type) => events(app, type).at(-1);

function setup(app, values, types = {}) {
  app.run(`board=Array(N).fill(2n);specials=Array(N).fill(null);
    for (const [index, exp] of Object.entries(${JSON.stringify(values)})) board[index]=1n<<BigInt(exp);
    for (const [index, type] of Object.entries(${JSON.stringify(types)})) specials[index]=type;
    render();`);
}

async function move(app, selection) {
  await app.run(`path=${JSON.stringify(selection)};commit()`);
  return latest(app, 'chain');
}

test('records every selected rule, overlapping possibilities, ordered rainbow values and blast effects', async () => {
  for (const [exponents, rule, ratio] of [
    [[3, 3], 'equal', 1], [[1, 2], 'step', 2], [[1, 3, 5], 'step', 4], [[1, 4, 7, 10], 'step', 8]
  ]) {
    const app = game();
    setup(app, exponents);
    const chain = await move(app, exponents.map((_, i) => i));
    assert.deepEqual(chain.rule, {kind: rule, ratio});
    assert.deepEqual(chain.tiles.map(tile => tile.exponent), exponents);
    assert.deepEqual(chain.after.board[chain.generatedIndex], [chain.generatedExponent]);
    assert.equal(chain.before.moves + 1, chain.after.moves);
    assert.equal(chain.length, exponents.length);
  }

  const app = game();
  app.run("score=10n;fever=2;run.playLogOverdrive='test-episode'");
  setup(app, {0: 2, 1: 3, 4: 2, 5: 2, 6: 4}, {0: 'bomb', 1: 'rainbow', 5: 'bomb'});
  assert.equal(await move(app, [0, 1, 2, 3, 4]), undefined);
  // The effective OD route is 4→4→4→4→4; distinguish stored from effective rainbow values.
  setup(app, {0: 2, 1: 3, 2: 2, 3: 2, 4: 2, 5: 2, 6: 4}, {0: 'bomb', 1: 'rainbow', 5: 'bomb'});
  const active = await move(app, [0, 1, 2, 3, 4]);
  assert.deepEqual(active.qualifyingRules, [{kind: 'overdrive_pair', ratio: null}, {kind: 'equal', ratio: 1}]);
  assert.deepEqual(active.tiles[1], {index: 1, type: 'rainbow', exponent: 3, effectiveExponent: 2});
  assert.equal(active.overdriveId, 'test-episode');
  assert.deepEqual(active.effects.detonated.map(tile => tile.trigger), ['chain', 'blast']);
  assert.ok(active.effects.collateral.some(tile => tile.index === 6 && tile.exponent === 4));
  assert.ok(active.effects.blastProtected.some(tile => tile.index === 1 && tile.outcome === 'merged'));
  assert.equal(active.effects.longChainMultiplier, 2);
  assert.equal(active.effects.overdriveMultiplier, 2);
  assert.equal(BigInt(active.after.score) - BigInt(active.before.score), BigInt(active.scoreDelta));
  const step = game();
  setup(step, {0: 1, 2: 5}, {1: 'rainbow'});
  const rainbow = await move(step, [0, 1, 2]);
  assert.deepEqual(rainbow.rule, {kind: 'step', ratio: 4});
  assert.equal(rainbow.tiles[1].effectiveExponent, 3);
});

test('OD starts on the charge move, persists across reload and rewards, and ends after five linked moves', async () => {
  let app = game();
  app.run("startGame('rogue','OD-TEST');energy=90;");
  setup(app, [1, 1]);
  const trigger = await move(app, [0, 1]);
  const started = latest(app, 'overdrive_start');
  assert.equal(trigger.active, false);
  assert.equal(started.chainSeq, trigger.seq);
  assert.equal(started.chargeBefore + started.chargeAdded, started.threshold);
  assert.equal(started.state.overdrive.remaining, 5);
  assert.equal(started.state.remainingHands, 11);
  app = game(app.data);
  for (let i = 0; i < 5; i++) {
    setup(app, [1, 2]);
    const chain = await move(app, [0, 1]);
    assert.equal(chain.overdriveId, started.id);
    assert.equal(chain.before.overdrive.remaining, 5 - i);
    if (i === 1) {
      app.run("run.rogue.phase='reward';run.rogue.offers=['extraHands'];chooseReward('extraHands')");
      assert.equal(latest(app, 'stage_transition').state.overdrive.id, started.id);
    }
  }
  const ended = latest(app, 'overdrive_end');
  assert.equal(ended.id, started.id);
  assert.equal(ended.reason, 'duration_elapsed');
  const linked = events(app, 'chain').filter(e => e.overdriveId === started.id);
  assert.equal(linked.length, 5);
  assert.equal(linked.reduce((sum, e) => sum + BigInt(e.scoreDelta), 0n),
    BigInt(ended.state.score) - BigInt(started.state.score));
  const hands = events(app, 'hands_change').filter(e => e.overdriveId === started.id);
  assert.equal(hands.filter(e => e.reason === 'chain').reduce((sum, e) => sum + e.delta, 0), -5);
  assert.equal(hands.reduce((sum, e) => sum + e.delta, 0), ended.state.remainingHands - started.state.remainingHands);
  assert.equal(ended.state.overdrive.remaining, 0);
});

test('reward selections survive sequence checkpoints, record exact effects, and leave cancelled attempts unapplied', () => {
  const first = game();
  first.run("startGame('rogue','REWARDS');run.rogue.phase='reward';run.rogue.offers=['double2','eraseTile','defuse'];showRewards();");
  setup(first, {0: 3, 6: 5}, {6: 'bomb'});
  first.run("beginRewardTarget('defuse');rewardTargetTap(6);$('rewardTargetCancel').onclick();beginRewardTarget('double2');rewardTargetTap(0)");
  const reloaded = game(first.data);
  assert.equal(current(reloaded).integrity.status, 'in_progress');
  assert.equal(events(reloaded, 'reward_selected').length, 2);
  const cancelled = latest(reloaded, 'reward_selection_cancelled');
  reloaded.run("beginRewardTarget('double2');rewardTargetTap(0);$('rewardTargetConfirm').onclick()");
  const applied = latest(reloaded, 'reward_applied');
  assert.notEqual(applied.selectionId, cancelled.selectionId);
  assert.ok(events(reloaded, 'reward_selected').some(e => e.selectionId === applied.selectionId && e.offerId === applied.offerId));
  assert.equal(applied.targetCount, 2);
  assert.equal(applied.selectedTile.index, 0);
  assert.deepEqual(applied.before.board, applied.after.board);
  assert.ok(applied.deckChanges.every(change => change.after[1] === change.before[1] + 1));
  assert.equal(latest(reloaded, 'stage_transition').state.stage, 2);

  for (const kind of ['eraseTile', 'defuse', 'rainbow', 'extraHands', 'bombDown', 'bombUp',
    'double', 'double3', 'doubleAll', 'half', 'halfAll', 'add', 'remove']) {
    const app = game();
    app.run(`startGame('rogue','REWARD-${kind}');run.rogue.phase='reward';run.rogue.offers=['${kind}'];run.rogue.hands=4`);
    setup(app, {6: 5}, {6: 'bomb'});
    assert.equal(app.run(`chooseReward('${kind}', ['eraseTile','defuse'].includes('${kind}') ? 6 : rewardCards('${kind}').find(c=>c.exp===2)?.id)`), true);
    const effect = latest(app, 'reward_applied');
    assert.equal(effect.before.remainingHands, effect.after.remainingHands);
    const stage = latest(app, 'stage_transition');
    assert.equal(events(app, 'hands_change').reduce((sum, e) => sum + e.delta, 0),
      stage.state.remainingHands - effect.before.remainingHands);
    if (kind === 'eraseTile' || kind === 'defuse') {
      assert.equal(effect.bombRemoval.tile.index, 6);
      assert.equal(effect.bombRemoval.detonated, false);
      assert.equal(effect.targetCount, 1);
      assert.equal(effect.fall.spawned.length, kind === 'eraseTile' ? 1 : 0);
    } else if (kind === 'rainbow') {
      assert.equal(effect.deckChanges[0].after[2], 'rainbow');
      assert.equal(effect.deckChanges[0].before, null);
    } else if (kind.startsWith('bomb')) {
      assert.equal(effect.parameters.bombRatePercent.after, kind === 'bombUp' ? 12 : 5);
    } else if (kind === 'extraHands') {
      assert.equal(latest(app, 'hands_change').reason, 'reward_extra_hands');
      assert.equal(latest(app, 'hands_change').delta, 2);
    }
  }
});

test('exports the historical array, isolates UI churn, and detects truncated, missing and duplicated sequences', async () => {
  const legacy = [{name: 'game_run_start', local: {run_id: 'old-id', seed: 'OLD'}}];
  const app = game({[legacyKey]: JSON.stringify(legacy)});
  app.run("startGame('rogue','EXPORT');");
  await app.run('path=findHint();commit()');
  app.run("finishRun('abandoned',elapsed(),false)");
  // Seed the cap and exercise the real UI writer without thousands of redundant rewrites.
  app.data[uiKey] = JSON.stringify(Array.from({length: 4000}, () => ({name: 'game_screen_time'})));
  app.run("for(let i=0;i<50;i++){run={...run};telemetry.updateScreen();}");
  const id = app.run('run.id');
  assert.equal(JSON.parse(app.data[uiKey]).length, 4000);
  assert.equal(current(app).integrity.status, 'complete');
  const restored = game(app.data);
  restored.els.exportTelemetry.onclick();
  restored.els.exportLegacyTelemetry.onclick();
  const v2 = JSON.parse(await restored.downloads[0].blob.text());
  assert.equal(v2.exportVersion, 2);
  assert.deepEqual(v2.legacyTelemetry, legacy);
  assert.deepEqual(JSON.parse(await restored.downloads[1].blob.text()), legacy);
  const validate = data => json(restored, `playLog.validateExport(${JSON.stringify(data)})`);
  assert.deepEqual(validate(v2.gameplay).runs.find(run => run.id === id).issues, []);
  for (const damage of [
    run => run.events.pop(),
    run => run.events.splice(1, 1),
    run => run.events.splice(1, 0, run.events[1])
  ]) {
    const corrupted = structuredClone(v2.gameplay);
    damage(corrupted.runs.find(run => run.id === id));
    assert.ok(validate(corrupted).runs.find(run => run.id === id).issues.length);
  }
  const missing = structuredClone(v2.gameplay);
  missing.runs = missing.runs.filter(run => run.id !== id);
  assert.ok(validate(missing).issues.includes('missing_run'));
  const chainBatch = Object.keys(app.data).find(key => key.startsWith(logKey + id + ':') &&
    JSON.parse(app.data[key]).events.some(e => e.type === 'chain'));
  delete app.data[chainBatch];
  assert.equal(current(game(app.data)).integrity.status, 'incomplete');
  assert.throws(() => JSON.parse(JSON.stringify(v2).slice(0, -20)), SyntaxError);
});

test('run retention drops whole old runs and preserves both suspended and current runs', async () => {
  const app = game();
  const normalId = app.run('run.id');
  app.run("startGame('rogue','PAUSE')");
  const rogueId = app.run('run.id');
  await app.run('path=findHint();commit()');
  app.run("for(let i=0;i<18;i++){startGame('score60','FINISH-'+i);finishRun('complete',60000,false);}");
  let logs = exported(app).runs;
  assert.equal(logs.filter(log => log.integrity.status === 'complete').length, 12);
  assert.equal(logs.find(log => log.id === normalId).integrity.status, 'in_progress');
  assert.equal(logs.find(log => log.id === rogueId).integrity.status, 'in_progress');
  assert.ok(logs.every(log => !log.integrity.issues.length));
  app.run("$('resumeRogue').onclick()");
  await app.run('path=findHint();commit()');
  assert.equal(current(app).id, rogueId);
  assert.equal(events(app, 'chain').length, 2);
  assert.equal(current(app).integrity.status, 'in_progress');
});

test('legacy saves are explicitly partial while their subsequent board and events are preserved', async () => {
  const app = game({'overdrive2248-v1': JSON.stringify({board: Array(35).fill(4), score: '16', best: '32', fever: 2})});
  await app.run('path=[0,1];commit()');
  const log = current(app);
  assert.ok(log.integrity.issues.includes('started_before_logging'));
  assert.deepEqual(log.events[0].state.board, Array.from({length: 35}, () => [2]));
  assert.equal(latest(app, 'chain').overdriveId, latest(app, 'overdrive_start').id);
});

test('the checkpoint detects a missing persisted tail for a run after switching away', async () => {
  const app = game();
  app.run("startGame('score60','MISSING-TAIL')");
  const id = app.run('run.id');
  await app.run('path=findHint();commit()');
  app.run("finishRun('complete',60000,false);startGame('normal','NEXT')");
  const tail = Object.keys(app.data).find(key => key.startsWith(logKey + id + ':') &&
    JSON.parse(app.data[key]).events.some(event => event.type === 'run_end'));
  delete app.data[tail];
  const log = exported(game(app.data)).runs.find(run => run.id === id);
  assert.deepEqual(log.integrity.issues, ['event_count', 'last_sequence', 'run_end']);
});

function availableRoutes(state) {
  const app = game();
  return new Set(json(app, `(() => {
    const state=${JSON.stringify(state)};
    board=state.board.map(([exp])=>1n<<BigInt(exp));
    specials=state.board.map(([,type])=>type??null);
    fever=state.overdrive.remaining;
    const routes=[];
    function visit(path){
      const options=routeOptions(path);
      if(!options.length)return;
      if(mergeOption(path,options))routes.push(path.join(','));
      if(path.length<4)for(const next of neighbors(path.at(-1)))if(!path.includes(next))visit([...path,next]);
    }
    for(let i=0;i<N;i++)visit([i]);
    return routes;
  })()`));
}

test('seeded play reconstructs the board and measures stage, reward, OD, and bomb outcomes from the export', async t => {
  const app = game();
  app.run("startGame('rogue','LOG-REPLAY')");
  const id = app.run('run.id');
  let liveBefore = json(app, 'observedState()');
  const liveAfter = new Map();
  for (let i = 0; i < 40 && app.run('run.status') === 'playing'; i++) {
    if (app.run("run.rogue.phase==='reward'")) {
      app.run(`(() => {
        const offers=run.rogue.offers;
        const kind=['eraseTile','extraHands','doubleAll','rainbow',...offers].find(k=>offers.includes(k));
        const target=kind==='eraseTile'?0:kind==='defuse'?specials.indexOf('bomb'):rewardCards(kind)[0]?.id;
        if(!chooseReward(kind,target))throw Error('Invalid reward in seeded play');
      })()`);
      liveBefore = json(app, 'observedState()');
    } else {
      const liveMove = liveBefore.moves + 1;
      await app.run('path=findHint();commit()');
      const chain = latest(app, 'chain');
      assert.deepEqual(chain.before.board, liveBefore.board);
      liveBefore = json(app, 'observedState()');
      liveAfter.set(liveMove, liveBefore.board);
    }
  }

  app.els.exportTelemetry.onclick();
  const exportText = await app.downloads.at(-1).blob.text();
  const gameplay = JSON.parse(exportText).gameplay;
  const log = gameplay.runs.find(run => run.id === id);
  assert.equal(log.integrity.status, 'complete');
  const report = {stages: {}, od: {}, removedByBlast: 0};
  const stageStats = stage => report.stages[stage] ??= {count: 0, lengthSum: 0, lengths: {}, handDelta: 0};
  let state = log.events[0].state;
  const hands = {remaining: state.remainingHands};
  const episodes = new Map();
  const chains = log.events.filter(event => event.type === 'chain');
  for (const event of log.events.slice(1)) {
    if (event.type === 'chain') {
      assert.deepEqual(event.before.board, state.board);
      const repaired = log.events.find(e => e.type === 'board_rescue' && e.chainSeq === event.seq);
      assert.deepEqual(repaired?.state.board ?? event.after.board, liveAfter.get(event.move));
      const stage = stageStats(event.stage);
      stage.count++;
      stage.lengthSum += event.length;
      stage.lengths[event.length] = (stage.lengths[event.length] || 0) + 1;
      report.removedByBlast += event.effects.collateral.length;
      state = event.after;
    }
    if (event.type === 'hands_change') {
      assert.equal(hands.remaining, event.before);
      hands.remaining += event.delta;
      assert.equal(hands.remaining, event.after);
      stageStats(event.stage).handDelta += event.delta;
    }
    if (event.type === 'reward_applied') {
      assert.deepEqual(event.before.board, state.board);
      state = event.after;
    }
    if (event.type === 'board_rescue' || event.type === 'stage_transition' || event.type === 'run_end') {
      state = event.state;
    }
    if (event.type === 'overdrive_start') episodes.set(event.id, event);
    if (event.type === 'overdrive_end') {
      const start = episodes.get(event.id);
      const active = chains.filter(chain => chain.overdriveId === event.id);
      const gain = active.reduce((total, chain) => total + BigInt(chain.scoreDelta), 0n);
      assert.equal(gain, BigInt(event.state.score) - BigInt(start.state.score));
      report.od[event.id] = {chains: active.length, scoreDelta: String(gain),
        maxExponentDelta: event.state.maxExponent - start.state.maxExponent};
    }
  }
  const erase = log.events.find(event => event.type === 'reward_applied' && event.kind === 'eraseTile');
  const beforeRoutes = availableRoutes(erase.before);
  const afterRoutes = availableRoutes(erase.after);
  const newlyLegal = [...afterRoutes].filter(route => !beforeRoutes.has(route));
  assert.ok(newlyLegal.length > 0);
  const next = chains.filter(chain => chain.seq > erase.seq).slice(0, 3);
  assert.equal(next.length, 3);
  assert.equal(next[0].before.stage, erase.stage + 1);
  assert.deepEqual(next[0].before.board, erase.after.board);
  assert.equal(hands.remaining, state.remainingHands);
  assert.equal(state.remainingHands, 0);
  assert.equal(state.phase, 'fail');
  assert.equal(state.status, 'abandoned');
  assert.equal(log.events.at(-1).reason, 'out_of_moves');
  assert.equal(chains.length, state.moves);
  report.newEraseRoutesLengthAtMost4 = newlyLegal.length;
  report.maxExponent = state.maxExponent;
  report.moves = state.moves;
  report.runBytes = Buffer.byteLength(JSON.stringify(log));
  report.storedCharacters = Object.entries(app.data)
    .filter(([key]) => key.startsWith(logKey + id + ':'))
    .reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  report.nextThreeLengths = next.map(chain => chain.length);
  t.diagnostic(JSON.stringify(report));
  if (process.env.PLAY_LOG_TEST_OUTPUT) writeFileSync(process.env.PLAY_LOG_TEST_OUTPUT, exportText + '\n');
});

test('a clearing chain closes a still-active OD episode with the final board and outcome', async () => {
  const app = game();
  app.run(`startGame('rogue','CLEAR-TEST');
    run.rogue.stage=10;run.rogue.progress=String(rogueGoal()-8n);energy=90`);
  setup(app, [1, 1]);
  await move(app, [0, 1]);
  const od = latest(app, 'overdrive_start');
  assert.equal(od.reason, 'charge_full');
  setup(app, [1, 2]);
  await move(app, [0, 1]);
  assert.equal(latest(app, 'overdrive_end').reason, 'run_end');
  assert.equal(latest(app, 'overdrive_end').id, od.id);
  const end = latest(app, 'run_end');
  assert.equal(end.reason, 'clear');
  assert.equal(end.state.status, 'complete');
  assert.equal(end.state.phase, 'win');
  assert.deepEqual(end.state.board, json(app, 'observedState().board'));
});

test('quota failures preserve the open run for export, identify loss after reload, and retry on the next move', async () => {
  const app = game();
  app.run(`startGame('rogue','QUOTA');
    let simulateQuota=true, underlyingSet=localStorage.setItem;
    localStorage.setItem=(key,value)=>{
      if(simulateQuota&&key.startsWith('${logKey}'))throw Error('quota');
      underlyingSet(key,value);
    };`);
  await app.run('path=findHint();commit()');
  assert.equal(current(app).integrity.status, 'in_progress');
  assert.equal(exported(app).unpersistedBatches, 1);
  assert.equal(current(game(app.data)).integrity.status, 'incomplete');
  app.run('simulateQuota=false');
  await app.run('path=findHint();commit()');
  assert.equal(exported(app).unpersistedBatches, 0);
  assert.equal(events(game(app.data), 'chain').length, 2);
});
