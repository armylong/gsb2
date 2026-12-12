# moldcool 验证报告

- 生成时间(本地): 2026-12-12 09:47:07
- 平台: macOS-27.2.1-arm64-arm-64bit / Python 3.12.14
- 门槛: 指定测点温度绝对误差 ≤ **0.08 °C**; 外壁热量相对误差 ≤ **1%**; 样本峰值内存 ≤ **512 MiB**

## 总览: 25 通过 / 0 失败

| 检查 | 结果 | 证据 |
|---|---|---|
| A_analytic_series vs exact Bessel series <=0.08C | ✅ PASS | max\|dT\|=0.0649 at (60, 'r050_x', 171.70809643988056, 171.64315961591723) |
| A_analytic_series prod vs fine radial ref <=0.08C | ✅ PASS | max\|dT\|=0.0649 at r050_x |
| A_analytic_series heat vs fine radial ref <=1% (t>=120s) | ✅ PASS | max rel dQcum=0.820% |
| H_homogeneous_switch temperature<=0.08C (designated stable rows) | ✅ PASS | max\|dT\|=0.0649 C at t=60 r050_x (p=171.7081 r=171.6432); immediate switch rows worst=0.6008 @r095_x |
| H_homogeneous_switch cumulative heat<=1% (t>=120 s) | ✅ PASS | max rel dQcum=0.820% worst=(120, 9348798.403842801, 9426100.545560077) |
| H switch-bracket records exist (299 s / 301 s) | ✅ PASS | Q(299)=9562 -> Q(301)=136500 W/m; T(r95)=81.94 -> 75.35 C across the 80->55 C step |
| M_two_material_switch temperature<=0.08C (designated stable rows) | ✅ PASS | max\|dT\|=0.0579 C at t=60 m_outer_near_if_n (p=157.9625 r=157.9046); immediate switch rows worst=0.7312 @m_near_wall |
| M_two_material_switch cumulative heat<=1% (t>=120 s) | ✅ PASS | max rel dQcum=0.763% worst=(120, 7275769.499413057, 7331721.205613108) |
| M switch-bracket records exist (249 s / 251 s) | ✅ PASS | Q(249)=8011 -> Q(251)=170550 W/m across the 90->60 C step |
| M interface temperature continuous (two arc points) | ✅ PASS | T(interface east/north @t=1500)=60.1700 / 60.1700 |
| R_robin_constant temperature<=0.08C (designated stable rows) | ✅ PASS | max\|dT\|=0.0037 C at t=60 r095_x (p=132.2913 r=132.2950); no immediate switch rows |
| R_robin_constant cumulative heat<=1% (t>=120 s) | ✅ PASS | max rel dQcum=0.000% worst=(1200, 19434263.301806796, 19434359.94723179) |
| I timestamps echoed exactly | ✅ PASS | single=[123.4]/[123.7] batch=[123.4, 123.7]; grid pair=[123.25]/[123.5] vs [123.25, 123.5] |
| I arbitrary close times: single vs batch agree | ✅ PASS | max\|dT\|=2.74e-08 C, max rel heat diff=3.98e-10 (tA dT=0.0e+00/tB dT=2.7e-08) |
| I dt-aligned close pair is bitwise identical across queries | ✅ PASS | grid pair max dT=0.0e+00/0.0e+00 max heat rel=0.0e+00/0.0e+00 |
| I insulated segment contributes zero heat | ✅ PASS | insulated rate/cum all zero; outer total == cool_wall rate |
| I energy balance closes | ✅ PASS | relative residual=0.0000 |
| H2_hole_edge hole centre is void (not material) | ✅ PASS | probe status=void, temperature=None |
| H2_hole_edge hole-edge results finite and physical | ✅ PASS | shared-arc T at times 180.00, 99.71, 71.28, 54.03, 43.45 |
| S sample counts 12 inserts/3 holes/96 events/200x2000 | ✅ PASS | inserts=12 holes=3 events=96 times=200 probes=2000 |
| S peak memory <= 512 MiB | ✅ PASS | solver-reported peak RSS=76.5 MiB; /usr/bin/time -l peak=59.9 MiB |
| S output dimensions and finiteness | ✅ PASS | n_times=200 n_probes=2000; all values finite=True |
| S sample vs fine grid convergence (designated, t>=120s, <=0.15C) | ✅ PASS | designated max\|dT\|=0.1170 at int_1258 (2 designated probe-time points >0.08); all-probe max=0.1170; heat cum rel=0.528% |
| S sample outer heat vs fine grid <=1% (t>=120s) | ✅ PASS | max rel dQcum=0.528% |
| S multi-material reveals slow thin edges | ✅ PASS | peak thin-thick lag multi=35.74 C @t=9 s vs uniform peak=3.84 C @t=27 s; at 1800 s multi=0.40 / uniform=0.04 C |

## 关键数值

### A_analytic_series vs exact Bessel series <=0.08C
```json
{
  "max_vs_analytic_C": 0.06494,
  "n_roots": 24
}
```
### A_analytic_series prod vs fine radial ref <=0.08C
```json
{
  "max_temp_diff_C": 0.06494
}
```
### A_analytic_series heat vs fine radial ref <=1% (t>=120s)
```json
{
  "max_heat_cum_rel": 0.008201
}
```
### H_homogeneous_switch
```json
{
  "prod_seconds": 288.3,
  "ref_seconds": 1.21,
  "nodes": 39977,
  "triangles": 78928,
  "max_dT_switch_near_C": 0.60075,
  "q_at_299": 9562.452967403475,
  "q_at_301": 136500.04085929645,
  "T_r095_at_299": 81.93816589462705,
  "T_r095_at_301": 75.34564825335269
}
```
### H_homogeneous_switch temperature<=0.08C (designated stable rows)
```json
{
  "max_temp_diff_C": 0.06494
}
```
### H_homogeneous_switch cumulative heat<=1% (t>=120 s)
```json
{
  "max_heat_cum_rel": 0.008201,
  "max_heat_rate_rel": 0.944319
}
```
### M_two_material_switch
```json
{
  "prod_seconds": 349.7,
  "ref_seconds": 1.37,
  "nodes": 39840,
  "triangles": 78654,
  "max_dT_switch_near_C": 0.73118,
  "q_at_249": 8010.583428934039,
  "q_at_251": 170549.7463446629
}
```
### M_two_material_switch temperature<=0.08C (designated stable rows)
```json
{
  "max_temp_diff_C": 0.05791
}
```
### M_two_material_switch cumulative heat<=1% (t>=120 s)
```json
{
  "max_heat_cum_rel": 0.007631,
  "max_heat_rate_rel": 0.96474
}
```
### R_robin_constant
```json
{
  "prod_seconds": 50.3,
  "ref_seconds": 1.17,
  "nodes": 39977,
  "triangles": 78928
}
```
### R_robin_constant temperature<=0.08C (designated stable rows)
```json
{
  "max_temp_diff_C": 0.00367
}
```
### R_robin_constant cumulative heat<=1% (t>=120 s)
```json
{
  "max_heat_cum_rel": 5e-06,
  "max_heat_rate_rel": 3.8e-05
}
```
### I arbitrary close times: single vs batch agree
```json
{
  "max_single_batch_dT": 2.7414159831096185e-08,
  "max_single_batch_heat_rel": 3.9768124768586654e-10
}
```
### I energy balance closes
```json
{
  "energy_rel_residual": 1.3340752795327544e-10
}
```
### H2_hole_edge
```json
{
  "edge_temperatures": [
    180,
    99.7118710990258,
    71.2757882034747,
    54.03261340531606,
    43.44891570600538
  ],
  "nodes": 38316,
  "triangles": 75416
}
```
### S sample counts 12 inserts/3 holes/96 events/200x2000
```json
{
  "inserts": 12,
  "holes": 3,
  "events": 96,
  "times": 200,
  "probes": 2000
}
```
### S peak memory <= 512 MiB
```json
{
  "peak_rss_mib": 76.5,
  "time_l_peak_mib": 59.9,
  "run_seconds": 215.8
}
```
### S output dimensions and finiteness
```json
{
  "nodes": 31198,
  "triangles": 61120,
  "steps": 4637,
  "solve_seconds": 215.675832708
}
```
### S_uniform_run_seconds
```json
188.0
```
### S sample vs fine grid convergence (designated, t>=120s, <=0.15C)
```json
{
  "sample_fine_max_desig_C": 0.11697,
  "sample_fine_max_global_C": 0.11697,
  "sample_desig_points_over_0p08": 2,
  "sample_fine_heat_cum_rel": 0.005279,
  "fine_nodes": 61569,
  "fine_triangles": 121290,
  "fine_seconds": 606.8
}
```
### S sample outer heat vs fine grid <=1% (t>=120s)
```json
{
  "sample_fine_heat_cum_rel_strict": 0.005279
}
```
### S_narrative
```json
{
  "peak_thin_minus_thick_multi_C": 35.741,
  "peak_time_multi_s": 9.045226130653266,
  "peak_thin_minus_thick_uniform_C": 3.836,
  "peak_time_uniform_s": 27.1356783919598,
  "lag_at_1800_multi_C": 0.4,
  "lag_at_1800_uniform_C": 0.042,
  "lag_curve_multi_sample": [
    0.0,
    21.847,
    11.589,
    7.536,
    5.66,
    4.55,
    3.678,
    3.046,
    2.654,
    2.186,
    1.838,
    1.566,
    1.302,
    1.108,
    0.865,
    0.837,
    0.708,
    0.455,
    0.528,
    0.407
  ],
  "lag_curve_uniform_sample": [
    0.0,
    2.513,
    1.248,
    0.826,
    0.641,
    0.527,
    0.431,
    0.358,
    0.311,
    0.255,
    0.215,
    0.184,
    0.15,
    0.132,
    0.104,
    0.092,
    0.076,
    0.05,
    0.057,
    0.043
  ],
  "thin_A_at_peak": 185.10789395191352,
  "thick_R_at_peak": 147.73428418322018
}
```
### S_energy
```json
{
  "initial_internal_energy_J_per_m": 16739142.371133532,
  "final_internal_energy_J_per_m": 2900422.4524037247,
  "delta_internal_energy_J_per_m": -13838719.918729808,
  "boundary_heat_cumulative_all_groups_J_per_m": 13711196.365069052,
  "residual_J_per_m": -127523.55366075598,
  "relative_residual": 0.009214981906538995
}
```

## 复现

```sh
./scripts/verify.sh
```

产物 JSON 在 `runs/verify/`,结构化指标在 `reports/metrics.json`。
