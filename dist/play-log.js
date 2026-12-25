'use strict';

const playLog = (() => {
  const schemaVersion = 1;
  const prefix = 'overdrive2248-gameplay-v1:';
  const outboxPrefix = 'overdrive2248-play-log-outbox-v1:';
  const completedRunLimit = 12;
  const completedCharacterBudget = 1_200_000;
  const pending = new Map();
  let hadStorageError = false;

  function validEvent(entry) {
    return Number.isSafeInteger(entry?.seq) && entry.seq > 0 &&
      typeof entry.type === 'string' && Number.isFinite(entry.at);
  }

  function readBatches() {
    const batches = new Map(pending);
    let unreadableBatches = 0;
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(prefix)) continue;
        try {
          const batch = JSON.parse(localStorage.getItem(key));
          if (typeof batch?.id !== 'string' || !Array.isArray(batch.events) ||
              (!batch.events.length && !Number.isInteger(batch.endedSeq)) || !batch.events.every(validEvent)) {
            throw Error('Invalid gameplay batch');
          }
          batches.set(key, batch);
        } catch {
          unreadableBatches++;
        }
      }
    } catch {
      hadStorageError = true;
    }
    return {batches, unreadableBatches};
  }

  function groupedBatches(batches) {
    const groups = new Map();
    for (const [key, batch] of batches) {
      if (!groups.has(batch.id)) groups.set(batch.id, []);
      groups.get(batch.id).push({key, batch});
    }
    return groups;
  }

  function prune(limit, keepId = null) {
    const protectedIds = new Set([run.id, normalSave?.run.id, rogueSave?.run.id]
      .filter(id => id && [run, normalSave?.run, rogueSave?.run].some(game =>
        game?.id === id && ['playing', 'finishing'].includes(game.status))));
    protectedIds.add(keepId);
    const groups = groupedBatches(readBatches().batches);
    const ended = [];
    for (const [id, entries] of groups) {
      const marker = entries.find(({batch}) => batch.endedSeq)?.batch;
      const end = entries.flatMap(({batch}) => batch.events).find(event => event.type === 'run_end');
      if (marker || end) ended.push({id, entries, at: marker?.endedAt ?? end.at});
    }
    ended.sort((a, b) => b.at - a.at);
    // Remove every batch of each victim. The end marker is removed last.
    let retainedCharacters = 0;
    const overBudget = ended.filter((group, index) => {
      retainedCharacters += group.entries.reduce((total, {key, batch}) =>
        total + key.length + JSON.stringify(batch).length, 0);
      return index >= limit || (index > 0 && retainedCharacters > completedCharacterBudget);
    });
    const removeGroup = overBudget.reverse().find(group => !protectedIds.has(group.id) && !uploadOwner(group.id));
    if (!removeGroup) return false;
    const keys = removeGroup.entries.sort((a, b) => Number(Boolean(a.batch.endedSeq))
      - Number(Boolean(b.batch.endedSeq)));
    try {
      for (const {key} of keys) {
        localStorage.removeItem(key);
        pending.delete(key);
      }
      return true;
    } catch {
      hadStorageError = true;
      return false;
    }
  }

  function persist(key, batch) {
    const data = JSON.stringify(batch);
    for (;;) {
      try {
        localStorage.setItem(key, data);
        pending.delete(key);
        return;
      } catch {
        if (prune(0, batch.id)) continue;
        pending.set(key, batch);
        if (!hadStorageError) toast('プレイログを保存できません。画面を閉じる前に書き出してください');
        hadStorageError = true;
        return;
      }
    }
  }

  function event(type, data, state) {
    return {type, stage: state.stage, move: state.moves, ...data};
  }

  function append(events, game = run) {
    if (!events.length || !game.id) return;
    const firstSeq = (game.playLogSeq || 0) + 1;
    const sequence = events.map((entry, index) => ({seq: firstSeq + index, at: Date.now(), ...entry}));
    game.playLogSeq = sequence.at(-1).seq;
    const batch = {
      id: game.id, seed: game.seed, mode: game.mode, rules: RULES,
      startedAt: game.startedAt ?? null, events: sequence
    };
    // A writer suffix preserves both branches if two tabs start with the same saved sequence.
    const key = prefix + game.id + ':' + firstSeq + ':' + newSeed();
    if (pending.size) {
      for (const [pendingKey, pendingBatch] of [...pending]) {
        if (!pending.has(pendingKey)) continue;
        persist(pendingKey, pendingBatch);
        if (pending.has(pendingKey)) break;
      }
    }
    const end = sequence.find(entry => entry.type === 'run_end');
    if (end) {
      // Persist the expected end independently, so storage loss of the tail is visible on reload.
      persist(prefix + game.id + ':end', {...batch, events: [], endedSeq: end.seq, endedAt: end.at});
    }
    persist(key, batch);
    if (sequence[0].type === 'run_start') {
      window.dispatchEvent(new CustomEvent('play-log-started', {detail: {id: game.id}}));
    }
    if (end) {
      window.dispatchEvent(new CustomEvent('play-log-ended', {detail: {id: game.id}}));
      while (prune(completedRunLimit)) {}
    }
  }

  function checkRun(log, expected) {
    const issues = [];
    const events = log.events;
    if (events.length !== expected.eventCount) issues.push('event_count');
    if (events.at(-1)?.seq !== expected.lastSeq) issues.push('last_sequence');
    if (new Set(events.map(e => e.seq)).size !== events.length) issues.push('duplicate_sequence');
    if (events.some((e, i) => e.seq !== i + 1)) issues.push('sequence_gap_or_order');
    if (events[0]?.type !== 'run_start') issues.push('missing_run_start');
    if (events[0]?.type === 'run_resume') issues.push('started_before_logging');
    if (Number.isInteger(expected.savedSeq) && expected.savedSeq < expected.lastSeq) issues.push('save_mismatch');
    const ends = events.filter(e => e.type === 'run_end');
    if (ends.length !== Number(expected.ended) || (ends.length && events.at(-1) !== ends[0])) {
      issues.push('run_end');
    }
    return issues;
  }

  function exportData() {
    const {batches, unreadableBatches} = readBatches();
    const groups = groupedBatches(batches);
    const savedGames = [normalSave?.run, rogueSave?.run, run].filter(game =>
      game?.playLogSeq && (groups.has(game.id) || ['playing', 'finishing'].includes(game.status)));
    const expectedById = new Map(savedGames.map(game => [game.id, game]));
    for (const [id, game] of expectedById) {
      if (!groups.has(id)) groups.set(id, [{batch: {
        id, seed: game.seed, mode: game.mode, rules: RULES, startedAt: game.startedAt ?? null, events: []
      }}]);
    }
    const manifest = [];
    const runs = [];
    for (const [id, entries] of groups) {
      const {seed, mode, rules, startedAt} = entries[0].batch;
      const events = entries.flatMap(({batch}) => batch.events).sort((a, b) => a.seq - b.seq);
      const saved = expectedById.get(id);
      const marker = entries.find(({batch}) => batch.endedSeq)?.batch;
      const ended = Boolean(marker) || events.some(entry => entry.type === 'run_end') ||
        ['complete', 'abandoned'].includes(saved?.status);
      const lastSeq = Math.max(marker?.endedSeq ?? 0, saved?.playLogSeq ?? 0, events.at(-1)?.seq ?? 0);
      const expected = {id, eventCount: lastSeq, lastSeq, ended, savedSeq: saved?.playLogSeq ?? null};
      const log = {id, seed, mode, rules, startedAt, events};
      const issues = checkRun(log, expected);
      manifest.push(expected);
      runs.push({...log, integrity: {
        status: issues.length ? 'incomplete' : ended ? 'complete' : 'in_progress', issues
      }});
    }
    return {
      schemaVersion, board: {rows: ROWS, columns: COLS},
      unreadableBatches, unpersistedBatches: pending.size, hadStorageError,
      manifest, runs
    };
  }

  function validateExport(data) {
    const issues = [];
    if (data?.schemaVersion !== schemaVersion) issues.push('schema_version');
    if (!Array.isArray(data?.manifest) || !Array.isArray(data?.runs) ||
        data.manifest.some(run => typeof run?.id !== 'string' || !Number.isSafeInteger(run.lastSeq) ||
          !Number.isSafeInteger(run.eventCount) || typeof run.ended !== 'boolean') ||
        data.runs.some(log => typeof log?.id !== 'string' || !Array.isArray(log.events) ||
          !log.events.every(validEvent))) {
      return {issues: [...issues, 'invalid_export'], runs: []};
    }
    const manifest = new Map(data.manifest.map(entry => [entry.id, entry]));
    const ids = new Set(data.runs.map(entry => entry.id));
    if (ids.size !== data.runs.length || manifest.size !== data.manifest.length) issues.push('duplicate_run');
    if (data.manifest.some(entry => !ids.has(entry.id))) issues.push('missing_run');
    if (data.runs.some(entry => !manifest.has(entry.id))) issues.push('unexpected_run');
    if (data.unreadableBatches) issues.push('unreadable_storage');
    if (data.unpersistedBatches) issues.push('unpersisted_storage');
    return {issues, runs: data.runs.map(log => ({
      id: log.id, issues: manifest.has(log.id) ? checkRun(log, manifest.get(log.id)) : ['unexpected_run']
    }))};
  }

  function uploadOwner(id) {
    try {
      return localStorage.getItem(outboxPrefix + id);
    } catch {
      return null;
    }
  }

  function reserveUpload(id, owner) {
    const prior = uploadOwner(id);
    if (prior) return prior === owner;
    localStorage.setItem(outboxPrefix + id, owner);
    return true;
  }

  function releaseUpload(id, owner) {
    if (uploadOwner(id) !== owner) return;
    localStorage.removeItem(outboxPrefix + id);
    while (prune(completedRunLimit)) {}
  }

  function uploadQueue(owner) {
    const ids = new Set();
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(outboxPrefix) && localStorage.getItem(key) === owner) {
        ids.add(key.slice(outboxPrefix.length));
      }
    }
    if (!ids.size) return {ready: [], incomplete: 0};
    const {schemaVersion, board, manifest, runs} = exportData();
    const expected = new Map(manifest.map(entry => [entry.id, entry]));
    const ready = [];
    let incomplete = 0;
    for (const log of runs) {
      if (!ids.delete(log.id)) continue;
      const record = expected.get(log.id);
      if (!record.ended) continue;
      if (log.integrity.status === 'complete') {
        ready.push({schemaVersion, board, manifest: record, run: log});
      } else {
        incomplete++;
      }
    }
    return {ready, incomplete: incomplete + ids.size};
  }

  return {append, event, exportData, validateExport, reserveUpload, releaseUpload, uploadQueue};
})();

window.playLogArchive = {
  reserveUpload: playLog.reserveUpload,
  releaseUpload: playLog.releaseUpload,
  uploadQueue: playLog.uploadQueue
};

function observedTile(index, values = board, types = specials) {
  return {index, type: types[index] || 'number', exponent: exponent(values[index])};
}

function observedState(saved = null) {
  const game = saved?.run || run;
  const values = saved ? saved.board.map(BigInt) : board;
  const types = saved?.specials || specials;
  const r = game.rogue;
  return {
    stage: r?.stage ?? null,
    moves: game.moves,
    remainingHands: r?.hands ?? null,
    progress: r?.progress ?? null,
    goal: r ? String(rogueGoal(r.stage)) : null,
    phase: r?.phase ?? null,
    status: game.status,
    score: saved?.score ?? String(score),
    maxExponent: exponent(maxTile(values.filter((_, index) => types[index] !== 'rainbow'))),
    board: values.map((value, index) => types[index] ? [exponent(value), types[index]] : [exponent(value)]),
    overdrive: {id: game.playLogOverdrive ?? null, charge: saved?.energy ?? energy, remaining: saved?.fever ?? fever},
    random: {deal: saved?.rngDeal ?? rngDeal, rescue: saved?.rngRescue ?? rngRescue,
      reward: r?.rewardRng ?? null},
    spawn: r ? {
      bombRatePercent: r.bombRate, handBonus: r.handBonus,
      deck: r.deck.map(card => [card.id, card.exp, card.type]), pile: [...r.pile]
    } : {bombRatePercent: NORMAL_BOMB_PERCENT, rainbowRatePercent: NORMAL_RAINBOW_PERCENT,
      maximumExponent: spawnExponentCap(values)}
  };
}

function observedFall(plan) {
  if (!plan) return {spawned: [], moved: []};
  return {
    spawned: plan.moves.filter(tile => tile.fresh).map(tile => ({
      index: tile.to, type: plan.specials[tile.to] || 'number', exponent: exponent(plan.board[tile.to])
    })),
    moved: plan.moves.filter(tile => !tile.fresh && tile.from !== tile.to).map(tile => [tile.from, tile.to])
  };
}

function observedRescue(repair) {
  return repair ? {anchor: repair.anchor, target: repair.target,
    beforeExponent: exponent(repair.before), afterExponent: exponent(repair.after)} : null;
}

function handsEvent(reason, before, after, state, details = {}) {
  return playLog.event('hands_change', {reason, before, after, delta: after - before,
    overdriveId: state.overdrive.id, ...details}, state);
}

function overdriveEvent(type, reason, id, state, details = {}) {
  return playLog.event(type, {id, reason, state, ...details}, state);
}

function logRunStart(source, rescue) {
  const state = observedState();
  const bombs = specials.flatMap((type, index) => {
    if (type !== 'bomb') return [];
    const tile = observedTile(index);
    if (rescue?.target === index) tile.exponent = exponent(rescue.before);
    return [tile];
  });
  playLog.append([playLog.event('run_start', {source, state, rescue: observedRescue(rescue), bombs}, state)]);
}

function logRunResume(repair) {
  const state = observedState();
  if (!run.playLogSeq) {
    const events = [playLog.event('run_resume', {state, reason: 'legacy_save', rescue: observedRescue(repair)}, state)];
    if (fever > 0) {
      run.playLogOverdrive = 'od-' + (events.length + 1);
      events.push(overdriveEvent('overdrive_start', 'legacy_resume', run.playLogOverdrive, observedState()));
    }
    playLog.append(events);
  } else if (repair) {
    playLog.append([playLog.event('board_rescue', {state, rescue: observedRescue(repair), reason: 'restore'}, state)]);
  }
}

function logRunEnd(reason, saved = null, status = 'abandoned') {
  const game = saved?.run || run;
  const state = observedState(saved);
  const events = [];
  if (!game.playLogSeq) events.push(playLog.event('run_resume', {state, reason: 'legacy_save'}, state));
  if (state.overdrive.id) {
    events.push(overdriveEvent('overdrive_end', 'run_end', state.overdrive.id, state));
  }
  events.push(playLog.event('run_end', {
    reason, state: {...state, status}, playTimeMs: telemetry.activeMs(game)
  }, state));
  playLog.append(events, game);
}

function observedRule(option) {
  return option.overdrive ? {kind: 'overdrive_pair', ratio: null} :
    {kind: option.ratio === 1 ? 'equal' : 'step', ratio: option.ratio};
}

function observeChain(selection, blast, active, value, gain) {
  const before = observedState();
  const option = mergeOption(selection);
  const tiles = selection.map((index, k) => ({
    ...observedTile(index), effectiveExponent: exponent(option.values[k])
  }));
  const qualifyingRules = routeOptions(selection, false).filter(rule => selection.length >= rule.minLength)
    .map(observedRule);
  if (option.overdrive) qualifyingRules.unshift(observedRule(option));
  const longChain = selection.length >= 5;
  return {
    before, active, acceptedAt: Date.now(), length: selection.length, tiles,
    rule: observedRule(option), qualifyingRules,
    specialTiles: tiles.filter(tile => tile.type !== 'number'),
    generatedExponent: exponent(value),
    effects: {
      longChainMultiplier: longChain ? 2 : 1,
      overdriveMultiplier: active ? 2 : 1,
      grossScore: String(value * (longChain ? 2n : 1n) * (active ? 2n : 1n)),
      blastPenalty: String(blast.bonus),
      detonated: [...blast.detonated].map(index => ({
        ...observedTile(index), trigger: selection.includes(index) ? 'chain' : 'blast'
      })),
      collateral: [...blast.cleared].map(index => observedTile(index)),
      blastProtected: [...blast.protectedCells].map(index => ({
        ...observedTile(index), outcome: index === selection.at(-1) ? 'merge_destination' : 'merged'
      })),
      rawScoreDelta: String(gain)
    }
  };
}

function logChain(move, plan, entered, acceptedAt) {
  const {before, active, ...chain} = move;
  const previousId = run.playLogOverdrive ?? null;
  const chainSeq = (run.playLogSeq || 0) + 1;
  move.seq = chainSeq;
  previous.chainSeq = chainSeq;
  const ended = active && fever === 0;
  if (entered) run.playLogOverdrive = 'od-' + chainSeq;
  if (ended) run.playLogOverdrive = null;
  const after = observedState();
  const events = [playLog.event('chain', {
    ...chain, before, after, active, elapsedMs: Math.round(acceptedAt),
    scoreDelta: String(BigInt(after.score) - BigInt(before.score)),
    overdriveId: active ? previousId : null,
    generatedIndex: plan.moves.find(tile => tile.merged).to,
    fall: observedFall(plan)
  }, after)];
  if (before.remainingHands !== after.remainingHands) {
    events.push(handsEvent('chain', before.remainingHands, after.remainingHands, after, {chainSeq, overdriveId: active ? previousId : null}));
  }
  if (entered) events.push(overdriveEvent('overdrive_start', 'charge_full', run.playLogOverdrive, after, {
    chainSeq, threshold: OVERDRIVE_CHARGE_THRESHOLD, chargeBefore: before.overdrive.charge,
    chargeAdded: chainCharge(chain.length)
  }));
  if (ended && previousId) {
    events.push(overdriveEvent('overdrive_end', 'duration_elapsed', previousId, after, {chainSeq}));
  }
  if (after.phase === 'reward' && before.phase !== 'reward') {
    events.push(playLog.event('reward_available', {offerId: 'stage-' + after.stage, offers: [...run.rogue.offers]}, after));
  }
  playLog.append(events);
}

function logUndo(before, previousOverdrive, undoneChainSeq) {
  const events = [];
  if (before.overdrive.id !== previousOverdrive && before.overdrive.id) {
    events.push(overdriveEvent('overdrive_end', 'undo', before.overdrive.id, before));
  }
  run.playLogOverdrive = previousOverdrive;
  if (fever > 0 && before.overdrive.id !== previousOverdrive) {
    run.playLogOverdrive = 'od-undo-' + ((run.playLogSeq || 0) + 1);
    events.push(overdriveEvent('overdrive_start', 'undo_restore', run.playLogOverdrive, observedState(), {
      restoredFrom: previousOverdrive
    }));
  }
  const after = observedState();
  events.push(playLog.event('undo', {before, after, undoneChainSeq}, after));
  playLog.append(events);
}

function logBoardReset(before, rescue) {
  const after = observedState();
  const events = [];
  if (before.overdrive.id) events.push(overdriveEvent('overdrive_end', 'board_reset', before.overdrive.id, before));
  run.playLogOverdrive = null;
  after.overdrive.id = null;
  events.push(playLog.event('board_reset', {before, after, rescue: observedRescue(rescue)}, after));
  playLog.append(events);
}

function logRewardSelection(kind) {
  const state = observedState();
  const selectionId = 'selection-' + ((run.playLogSeq || 0) + 1);
  playLog.append([playLog.event('reward_selected', {
    kind, selectionId, offerId: 'stage-' + state.stage,
    remainingHands: state.remainingHands, maxExponent: state.maxExponent
  }, state)]);
  return selectionId;
}

function observeReward(kind, card, index, target) {
  const before = observedState();
  const pending = target?.kind === kind ? target : null;
  return {
    kind, before, selectionId: pending?.selectionId ?? logRewardSelection(kind),
    offerId: 'stage-' + before.stage,
    selectedCardId: card && index === null ? card.id : null,
    selectedTile: (index ?? pending?.selectedIndex) != null ? observedTile(index ?? pending.selectedIndex) : null
  };
}

function logReward(observation, applied, fall, rescue) {
  const {before, kind, selectedTile} = observation;
  const after = observedState();
  const priorCards = new Map(before.spawn.deck.map(card => [card[0], card]));
  const newCards = new Map(applied.spawn.deck.map(card => [card[0], card]));
  const deckChanges = [];
  for (const id of new Set([...priorCards.keys(), ...newCards.keys()])) {
    const from = priorCards.get(id) ?? null;
    const to = newCards.get(id) ?? null;
    if (!from || !to || from[1] !== to[1] || from[2] !== to[2]) {
      deckChanges.push({id, before: from, after: to});
    }
  }
  const boardChanges = [];
  if (kind === 'defuse') {
    boardChanges.push({before: selectedTile, after: observedTile(selectedTile.index)});
  } else if (kind === 'eraseTile') {
    boardChanges.push({before: selectedTile, after: null});
  }
  const deckTargets = kind === 'doubleAll' || kind === 'halfAll'
    ? before.spawn.deck.filter(card => card[2] === 'number').map(card => card[0])
    : deckChanges.map(change => change.id);
  const events = [playLog.event('reward_applied', {
    ...observation, after: applied, deckTargets, deckChanges, boardChanges, fall,
    rescue: observedRescue(rescue), targetCount: deckTargets.length + boardChanges.length,
    parameters: {
      bombRatePercent: {before: before.spawn.bombRatePercent, after: applied.spawn.bombRatePercent},
      handBonus: {before: before.spawn.handBonus, after: applied.spawn.handBonus}
    },
    bombRemoval: selectedTile?.type === 'bomb' && boardChanges.length
      ? {reason: kind, tile: selectedTile, detonated: false} : null
  }, applied)];
  const baseAndPriorBonus = after.remainingHands - (applied.spawn.handBonus - before.spawn.handBonus);
  events.push(handsEvent('stage_advance', applied.remainingHands, baseAndPriorBonus, after, {
    fromStage: before.stage, selectionId: observation.selectionId
  }));
  if (baseAndPriorBonus !== after.remainingHands) {
    events.push(handsEvent('reward_extra_hands', baseAndPriorBonus, after.remainingHands, after, {
      fromStage: before.stage, selectionId: observation.selectionId
    }));
  }
  events.push(playLog.event('stage_transition', {
    fromStage: before.stage, toStage: after.stage, selectionId: observation.selectionId, state: after
  }, after));
  playLog.append(events);
}
