const assert = require('node:assert/strict');
const {test} = require('node:test');
const {game} = require('./harness.cjs');

function withBoard(tiles, effects = {}) {
  const g = game();
  // Leave the rest of the board without equal neighbors or step routes.
  g.run(`
    board = Array.from({length: N}, (_, i) => 16n ** BigInt(i + 2));
    specials = Array(N).fill(null);
    fever = 0;
    [${tiles.map(value => BigInt(value) + 'n').join(',')}].forEach((value, i) => board[i] = value);
    for (const [i, type] of Object.entries(${JSON.stringify(effects)})) specials[i] = type;
    render();
  `);
  return g;
}

test('step chains scale their merge bonus with the ratio', async () => {
  const double = withBoard([2, 4]);
  assert.equal(double.run('add(0) && add(1)'), true);
  assert.equal(double.run('validPath(path)'), true);
  await double.run('commit()');
  assert.equal(double.run('score'), 8n);

  const quadruple = withBoard([2, 8, 32]);
  assert.equal(quadruple.run('add(0) && add(1)'), true);
  assert.equal(quadruple.run('validPath(path)'), false);
  assert.match(quadruple.els.result.textContent, /3枚/);
  const before = quadruple.run('encode(board)');
  await quadruple.run('commit()');
  assert.equal(quadruple.run('run.moves'), 0);
  assert.equal(quadruple.run('encode(board)'), before);
  assert.equal(quadruple.run('add(2) && validPath(path)'), true);
  await quadruple.run('commit()');
  assert.equal(quadruple.run('score'), 128n);

  const octuple = withBoard([2, 16, 128, 1024]);
  octuple.run('add(0); add(1); add(2)');
  assert.equal(octuple.run('validPath(path)'), false);
  assert.match(octuple.els.result.textContent, /4枚/);
  assert.equal(octuple.run('add(3) && validPath(path)'), true);
  await octuple.run('commit()');
  assert.equal(octuple.run('score'), 8192n);

  const rainbowEnd = withBoard([2, 16, 128, 1024], {3: 'rainbow'});
  rainbowEnd.run('[0,1,2,3].forEach(add)');
  assert.equal(rainbowEnd.run('encode(pathValues(path))'), '["2","16","128","1024"]');
  assert.equal(rainbowEnd.run('merged(path)'), 8192n);

  const equal = withBoard([4, 4]);
  equal.run('add(0); add(1)');
  await equal.run('commit()');
  assert.equal(equal.run('score'), 8n);
});

test('hints and rescue recognize each step length and an OD pair', () => {
  const triple = withBoard([2, 4, 8]);
  assert.equal(triple.run('encode(findHint())'), '[0,1,2]');
  assert.equal(triple.run('ensureMoves()'), null);

  const double = withBoard([2, 4, 128]);
  assert.equal(double.run('encode(findHint())'), '[0,1]');
  assert.equal(double.run('ensureMoves()'), null);

  const stranded = withBoard([2, 8, 128]);
  assert.equal(stranded.run('findHint().length'), 0);
  assert.equal(stranded.run('ensureMoves() !== null'), true);
  assert.equal(stranded.run('validPath(findHint())'), true);

  const octuple = withBoard([2, 16, 128, 1024]);
  assert.equal(octuple.run('validPath([0,1])'), false);
  assert.equal(octuple.run('validPath([0,1,2])'), false);
  assert.equal(octuple.run('encode(findHint())'), '[0,1,2,3]');
  assert.equal(octuple.run('ensureMoves()'), null);

  const strandedOctuple = withBoard([2, 16, 128, 2048]);
  assert.equal(strandedOctuple.run('findHint().length'), 0);
  assert.equal(strandedOctuple.run('ensureMoves() !== null'), true);

  const od = withBoard([2, 4, 128]);
  od.run('fever = 1');
  assert.equal(od.run('encode(findHint())'), '[0,1]');
  assert.equal(od.run('ensureMoves()'), null);
});

test('OD alternates the two start-based values and still allows step routes', () => {
  const g = withBoard([4, 8, 4, 8, 16]);
  assert.equal(g.run('validPath([0,1,2,3])'), false);
  g.run('fever = 3');
  assert.equal(g.run('mergeOption([0,1]).overdrive'), true);
  assert.equal(g.run('encode(pathValues([0,1,2,3]))'), '["4","8","4","8"]');
  assert.equal(g.run('merged([0,1,2,3])'), 32n);
  assert.equal(g.run('validPath([0,1,2,3,4])'), false);
  assert.equal(g.run('validPath([1,2])'), false);
  assert.equal(g.run('mergeOption([3,4]).overdrive'), true);
  g.run('board[2] = 16n');
  assert.equal(g.run('mergeOption([0,1,2]).ratio'), 2);
  g.run('board[1] = 16n; board[2] = 64n');
  assert.equal(g.run('mergeOption([0,1,2]).ratio'), 4);
  assert.equal(g.run('validPath([0,1])'), false);
  assert.equal(g.run('validPath([0,2])'), false);
  assert.equal(g.run('validPath([0,1,0])'), false);
});

test('rainbows keep their ordinary resolution and take the starting value in an OD merge', () => {
  const g = withBoard([4, 2, 8, 4, 4], {1: 'rainbow'});
  assert.equal(g.run('encode(pathValues([0,1]))'), '["4","4"]');
  assert.equal(g.run('validPath([0,1,2])'), false);
  g.run('fever = 2');
  assert.equal(g.run('encode(pathValues([0,1,2,3,4]))'), '["4","4","8","4","4"]');
  assert.equal(g.run('mergeOption([1,2,3])'), undefined);
  assert.equal(g.run('mergeOption([1,2]).ratio'), 1);
  assert.equal(g.run('merged([0,1,2,3,4])'), 32n);
  g.run('board[2] = 64n');
  assert.equal(g.run('encode(pathValues([0,1,2]))'), '["4","16","64"]');
});

test('OD consumes one hand, stacks with the combo, and applies blast penalties to actual values', async () => {
  const g = withBoard([4, 8, 4, 8, 4], {4: 'bomb', 9: 'rainbow'});
  g.run("normalItemState.hand=['undo']; render()");
  g.run('fever = 1; [0,1,2,3,4].forEach(add)');
  assert.match(g.els.route.textContent, /OD.*4 \/ 8/);
  await g.run('commit()');
  assert.equal(g.run('score'), 126n); // Merge to 32, double twice, then subtract the rainbow's 2.
  assert.equal(g.run('fever'), 0);
  assert.equal(g.run('run.moves'), 1);
  assert.equal(g.els.feverLabel.textContent, 'OVERDRIVE CHARGE');
  g.run("$('undo').onclick()");
  assert.equal(g.run('fever'), 1);
  assert.equal(g.run("specials[4]"), 'bomb');
});

test('charging activates OD on the following hand and ending a competition clears its display', async () => {
  const g = withBoard([4, 4]);
  g.run('energy = 90; add(0); add(1)');
  await g.run('commit()');
  assert.equal(g.run('score'), 8n);
  assert.equal(g.els.charge.textContent, '残り 5 手');
  g.run("startGame('score60','OD-END'); fever = 3; render()");
  assert.match(g.els.feverLabel.textContent, /SCORE ×2/);
  g.time(60001);
  g.run('settleRun()');
  assert.equal(g.els.feverLabel.textContent, 'OVERDRIVE CHARGE');
  assert.equal(g.run('overdriveActive()'), false);
});

test('loading a saved step-pair-only board rescues it and retains legacy competition records', () => {
  const source = withBoard([2, 8]);
  source.run('save()');
  const restored = game(source.data);
  assert.equal(restored.run('validPath(findHint())'), true);
  restored.run(`
    const prior = {id:'old', mode:'score60', rules:'overdrive-2', seed:'SEED', score:'100',
      elapsed:60000, maxExponent:4, moves:3, status:'complete'};
    window.recordStore.merge([prior, {...prior, id:'v3', rules:'overdrive-3'}, {...prior, id:'new', rules:RULES}]);
    renderRecords();
  `);
  assert.equal(restored.els.historyRows.children.length, 3);
  restored.run("$('rankingTab').onclick()");
  assert.equal(restored.els.historyRows.children.length, 1);
});
