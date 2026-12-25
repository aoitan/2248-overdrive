'use strict';
const telemetry = (() => {
  const legacyKey = 'overdrive2248-telemetry-v1';
  const key = 'overdrive2248-ui-telemetry-v1';
  const maxEvents = 4000;
  const screens = {
    gameMenu: 'menu', setupDialog: 'mode_select', finishDialog: 'result',
    rewardDialog: 'reward', deckDialog: 'deck', helpDialog: 'help', resetDialog: 'reset'
  };
  let current = null;
  let pageId;
  let openDialogs = [];

  function read(storageKey = key) {
    try {
      const events = JSON.parse(localStorage.getItem(storageKey));
      return Array.isArray(events) ? events : [];
    } catch {
      return [];
    }
  }

  function track(name, parameters = {}, game = run) {
    const event = {
      name,
      timestamp_ms: Date.now(),
      page_id: pageId ??= newSeed(),
      params: {rules_version: RULES, ...parameters},
      local: {run_id: game?.id, seed: game?.seed}
    };
    if (game) event.params.game_mode = game.mode;
    try {
      const events = read();
      events.push(event);
      localStorage.setItem(key, JSON.stringify(events.slice(-maxEvents)));
    } catch {
      // A telemetry quota or storage failure must never interrupt a game.
    }
  }

  function activeMs(game = run) {
    const currentMs = current?.game === game && current.playing
      ? Math.max(0, performance.now() - current.since) : 0;
    return Math.round((game.activeMs || 0) + currentMs);
  }

  function flush() {
    if (!current) return;
    const duration = Math.max(0, performance.now() - current.since);
    if (current.playing) current.game.activeMs = (current.game.activeMs || 0) + duration;
    if (duration >= 1) track('game_screen_time', {
      game_screen: current.screen, duration_ms: Math.round(duration)
    }, current.game);
    current = null;
  }

  function updateScreen() {
    if (document.hidden || !board.length) {
      flush();
      return;
    }
    const id = openDialogs.at(-1);
    const screen = id === 'historyDialog' ? recordTab : screens[id] || 'board';
    const playing = ['playing', 'finishing'].includes(run.status) &&
      (screen === 'board' || screen === 'reward');
    if (current?.screen === screen && current.game === run && current.playing === playing) return;
    flush();
    current = {screen, game: run, since: performance.now(), playing};
    track('game_screen_view', {game_screen: screen});
  }

  function start() {
    $('exportLegacyTelemetry').hidden = !read(legacyKey).length;
    track('game_open', {}, null);
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(records => {
        for (const {target} of records) {
          const id = target.id;
          openDialogs = openDialogs.filter(open => open !== id);
          if (target.open) openDialogs.push(id);
        }
        updateScreen();
      });
      for (const id of [...Object.keys(screens), 'historyDialog']) {
        const dialog = $(id);
        if (!dialog) continue;
        if (dialog.open) openDialogs.push(id);
        observer.observe(dialog, {attributes: true, attributeFilter: ['open']});
      }
    }
    updateScreen();
    document.addEventListener('visibilitychange', updateScreen);
    window.addEventListener('pagehide', flush);
    window.addEventListener('pageshow', updateScreen);
    setInterval(() => {
      if (!current) return;
      const next = current;
      flush();
      if (!document.hidden) current = {...next, since: performance.now()};
    }, 30000);
  }

  function finish(reason, saved = null, status = 'abandoned') {
    if (!saved) flush();
    logRunEnd(reason, saved, status);
  }

  function downloadFile(data, filename) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function download() {
    downloadFile({
      format: 'overdrive-play-log', exportVersion: 2, exportedAt: new Date().toISOString(),
      gameplay: playLog.exportData(), uiTelemetry: read(),
      legacyTelemetry: read(legacyKey)
    }, 'overdrive-play-log.json');
  }

  function downloadLegacy() {
    downloadFile(read(legacyKey), 'overdrive-play-log-legacy.json');
  }

  return {activeMs, updateScreen, start, finish, download, downloadLegacy};
})();
