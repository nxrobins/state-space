afterAll(() => {
  enabled = false;
  const start = vi.spyOn(GameModel.prototype, 'startRun').mockImplementation(() => {});
  try {
    expect(() => startScenario('missing-run')).toThrow('run was not created');
    expect(start).toHaveBeenCalledWith('missing-run');
  } finally {
    start.mockRestore();
  }
  const run = { hand: [], scrap: 7, energy: 3 };
  giveCard(run, 'build_ember', { energy: 0 });
  expect(run.scrap).toBe(7);
  giveCard(run, 'build_ember', { energy: 0, scrap: 0 });
  expect([run.energy, run.scrap]).toEqual([0, 0]);
  const a = new MemoryStorage(), b = new MemoryStorage();
  a.setItem('key', 'only on a');
  expect(b.getItem('key')).toBeNull();
  console.info('Checked missing run, omitted and zero scrap, and isolated storage.');
});
