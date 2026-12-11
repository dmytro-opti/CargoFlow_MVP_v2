import app
r=app.optimize()
for v in r.values():
 assert v['routes'] and all(len(x['orders']) in (2,3) for x in v['routes'])
 assert all(x['empty_km']<=x['km'] for x in v['routes'])
 assert v['routes']==sorted(v['routes'],key=lambda x:(-x['profit'],x['empty_km'],x['hours']))
 for x in v['routes']:
  assert abs(x['revenue']-sum(x['costs'].values())-x['profit'])<.04
  assert len(set(x['orders']))==len(x['orders'])
assert app.evaluate(app.VEHICLES[0],[app.parse(app.RAW[6])]) is None
assert app.optimize([])['VAN']['routes']==[]
try: app.parse('bad')
except ValueError: pass
else: raise AssertionError('invalid input accepted')
print('Smoke tests passed')
r=app.optimize(require_backhaul=True)
assert len(r)==4
for v in r.values():
 assert v['routes']
 assert all(x['paid_return'] and x['return_empty_km']==0 for x in v['routes'])
assert all(x['costs']['tolls']==0 for v in app.optimize(toll_factor=0).values() for x in v['routes'])
assert app.evaluate(app.VEHICLES[0],[app.parse(app.RAW[-1])]) is None
assert all(x['useful_pct']>=90 for v in app.optimize(min_useful=90).values() for x in v['routes'])
print('V2 tests passed')
