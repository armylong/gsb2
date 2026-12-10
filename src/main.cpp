// meltcalc - local melting-front calculator (enthalpy method, 1D/2D).
//
// Usage:
//   meltcalc run1d --N 400 --len 0.1 --tend 30000 --Tinit -0.02 \
//            --bc-left fixed:10 --bc-right adiabatic --out case1d
//   meltcalc run2d --nx 80 --ny 80 --lx 0.05 --ly 0.05 --tend 3000 \
//            --bc-left fixed:8 --bc-bottom fixed:8 --out case2d
//   meltcalc stefan --N 400          # 1D run + Neumann reference comparison
//
// BC syntax:  fixed:<T[K]> | flux:<q[W/m2]> | adiabatic |
//             flux-schedule:t0:q0,t1:q1,...   (piecewise constant, + = into domain)
#include "solver1d.hpp"
#include "solver2d.hpp"
#include "stefan.hpp"
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

static std::string argStr(const std::vector<std::string>& a, const char* key,
                          const char* def) {
  for (size_t i = 1; i + 1 < a.size(); ++i)
    if (a[i] == key) return a[i + 1];
  return def;
}
static double argD(const std::vector<std::string>& a, const char* k, double d) {
  return std::atof(argStr(a, k, std::to_string(d).c_str()).c_str());
}
static int argI(const std::vector<std::string>& a, const char* k, int d) {
  return std::atoi(argStr(a, k, std::to_string(d).c_str()).c_str());
}

static BC parseBC(const std::string& s) {
  if (s == "adiabatic") return BC::adiabatic();
  if (s.rfind("fixed:", 0) == 0) return BC::fixedT(std::atof(s.c_str() + 6));
  if (s.rfind("flux:", 0) == 0) return BC::flux(std::atof(s.c_str() + 5));
  if (s.rfind("flux-schedule:", 0) == 0) {
    std::vector<std::pair<double, double>> sch;
    std::string rest = s.substr(14);
    size_t pos = 0;
    while (pos < rest.size()) {
      size_t comma = rest.find(',', pos);
      std::string tok = rest.substr(pos, comma == std::string::npos ? comma : comma - pos);
      size_t colon = tok.find(':');
      sch.emplace_back(std::atof(tok.c_str()), std::atof(tok.c_str() + colon + 1));
      if (comma == std::string::npos) break;
      pos = comma + 1;
    }
    return BC::fluxSchedule(std::move(sch));
  }
  std::fprintf(stderr, "unknown BC spec: %s\n", s.c_str());
  std::exit(2);
}

static Material argMaterial(const std::vector<std::string>& a) {
  Material m{1000.0, 2000.0, 2.0, 334000.0, 0.0, 0.05};
  m.rho = argD(a, "--rho", m.rho);
  m.cp = argD(a, "--cp", m.cp);
  m.k = argD(a, "--k", m.k);
  m.L = argD(a, "--latent", m.L);
  m.Tm = argD(a, "--Tm", m.Tm);
  m.dT = argD(a, "--dT", m.dT);
  return m;
}

static void writeTimeseriesHeader(FILE* f, int dim) {
  if (dim == 1)
    std::fprintf(f, "t,front,iface_lo,iface_hi,liquid_frac,energy,qnet,qabs,rel_energy_err\n");
  else
    std::fprintf(f, "t,front_x_mid,front_y_mid,front_x_min,front_x_max,liquid_frac,energy,qnet,qabs,rel_energy_err\n");
}

static int run1d(const std::vector<std::string>& a) {
  Material m = argMaterial(a);
  int N = argI(a, "--N", 400);
  double len = argD(a, "--len", 0.1);
  double tend = argD(a, "--tend", 30000);
  double Tinit = argD(a, "--Tinit", m.Tm - m.dT);
  BC bl = parseBC(argStr(a, "--bc-left", "fixed:10"));
  BC br = parseBC(argStr(a, "--bc-right", "adiabatic"));
  std::string out = argStr(a, "--out", "case1d");
  int nout = argI(a, "--nout", 200);

  Solver1D s(m, len, N, Tinit, bl, br);
  double dt = s.stableDt(argD(a, "--safety", 0.45));
  FILE* fts = std::fopen((out + "_timeseries.csv").c_str(), "w");
  writeTimeseriesHeader(fts, 1);
  double t = 0.0, nextOut = 0.0;
  long step = 0, steps = (long)std::ceil(tend / dt);
  while (t < tend) {
    if (t >= nextOut) {
      auto ir = s.interfaceRange();
      std::fprintf(fts, "%.6g,%.8g,%.8g,%.8g,%.6g,%.8g,%.8g,%.8g,%.3g\n", t, s.front(),
                   ir.first, ir.second, s.liquidFraction(), s.energy(), s.qnet(),
                   s.qabs(), s.relEnergyError());
      nextOut += tend / nout;
    }
    s.step(t, dt);
    t += dt;
    ++step;
  }
  std::fclose(fts);
  FILE* ff = std::fopen((out + "_final.csv").c_str(), "w");
  std::fprintf(ff, "x,T,fs\n");
  for (int i = 0; i < N; ++i)
    std::fprintf(ff, "%.8g,%.8g,%.6g\n", (i + 0.5) * s.dx(), s.T()[i], s.fs()[i]);
  std::fclose(ff);
  std::printf("run1d done: %ld steps, front=%.6f m, liquid=%.4f, rel.E.err=%.3e\n",
              step, s.front(), s.liquidFraction(), s.relEnergyError());
  std::printf("wrote %s_timeseries.csv, %s_final.csv\n", out.c_str(), out.c_str());
  return 0;
}

static int run2d(const std::vector<std::string>& a) {
  Material m = argMaterial(a);
  int nx = argI(a, "--nx", 80), ny = argI(a, "--ny", 80);
  double lx = argD(a, "--lx", 0.05), ly = argD(a, "--ly", 0.05);
  double tend = argD(a, "--tend", 3000);
  double Tinit = argD(a, "--Tinit", m.Tm - m.dT);
  BC bl = parseBC(argStr(a, "--bc-left", "fixed:8"));
  BC br = parseBC(argStr(a, "--bc-right", "adiabatic"));
  BC bb = parseBC(argStr(a, "--bc-bottom", "fixed:8"));
  BC bt = parseBC(argStr(a, "--bc-top", "adiabatic"));
  std::string out = argStr(a, "--out", "case2d");
  int nout = argI(a, "--nout", 100);

  Solver2D s(m, lx, ly, nx, ny, Tinit, bl, br, bb, bt);
  double dt = s.stableDt(argD(a, "--safety", 0.4));
  FILE* fts = std::fopen((out + "_timeseries.csv").c_str(), "w");
  writeTimeseriesHeader(fts, 2);
  double t = 0.0, nextOut = 0.0;
  long step = 0;
  while (t < tend) {
    if (t >= nextOut) {
      auto ex = s.frontExtentX();
      std::fprintf(fts, "%.6g,%.8g,%.8g,%.8g,%.8g,%.6g,%.8g,%.8g,%.8g,%.3g\n", t,
                   s.frontAtRow(ny / 2), s.frontAtCol(nx / 2), ex.first, ex.second,
                   s.liquidFraction(), s.energy(), s.qnet(), s.qabs(),
                   s.relEnergyError());
      nextOut += tend / nout;
    }
    s.step(t, dt);
    t += dt;
    ++step;
  }
  std::fclose(fts);
  FILE* ff = std::fopen((out + "_final.csv").c_str(), "w");
  std::fprintf(ff, "x,y,T,fs\n");
  for (int j = 0; j < ny; ++j)
    for (int i = 0; i < nx; ++i)
      std::fprintf(ff, "%.8g,%.8g,%.8g,%.6g\n", (i + 0.5) * s.dx(), (j + 0.5) * s.dy(),
                   s.T()[j * nx + i], s.fs()[j * nx + i]);
  std::fclose(ff);
  std::printf("run2d done: %ld steps, front(mid row)=%.6f m, liquid=%.4f, rel.E.err=%.3e\n",
              step, s.frontAtRow(ny / 2), s.liquidFraction(), s.relEnergyError());
  std::printf("wrote %s_timeseries.csv, %s_final.csv\n", out.c_str(), out.c_str());
  return 0;
}

static int runStefan(const std::vector<std::string>& a) {
  Material m = argMaterial(a);
  m.dT = argD(a, "--dT", 0.02);
  int N = argI(a, "--N", 400);
  double len = argD(a, "--len", 0.1);
  double Tb = argD(a, "--Tb", 10.0);
  double Tinit = m.Tm - m.dT;
  double Ste = m.cp * (Tb - m.Tm) / m.L;
  double lambda = stefan::lambdaFromSte(Ste);
  double alpha = m.alpha();
  double x_target = argD(a, "--xtarget", 0.06);
  double tend = std::pow(x_target / (2 * lambda), 2) / alpha;

  Solver1D s(m, len, N, Tinit, BC::fixedT(Tb), BC::adiabatic());
  double dt = s.stableDt(0.45);
  std::printf("Ste=%.5f lambda=%.6f t_end=%.0f s\n", Ste, lambda, tend);
  std::printf("%10s %12s %12s %10s\n", "t[s]", "x_num[m]", "x_exact[m]", "rel_err");
  double t = 0.0;
  int nrep = 6;
  for (int rep = 1; rep <= nrep; ++rep) {
    double t_rep = tend * rep / nrep;
    while (t < t_rep) { s.step(t, dt); t += dt; }
    double xe = stefan::front(lambda, alpha, t);
    double xn = s.front();
    std::printf("%10.0f %12.6f %12.6f %10.4f%%\n", t, xn, xe,
                std::fabs(xn - xe) / xe * 100.0);
  }
  std::printf("rel energy error = %.3e\n", s.relEnergyError());
  return 0;
}

int main(int argc, char** argv) {
  std::vector<std::string> a(argv, argv + argc);
  if (argc < 2) {
    std::fprintf(stderr, "usage: meltcalc run1d|run2d|stefan [options]\n");
    return 2;
  }
  std::string cmd = argv[1];
  if (cmd == "run1d") return run1d(a);
  if (cmd == "run2d") return run2d(a);
  if (cmd == "stefan") return runStefan(a);
  std::fprintf(stderr, "unknown command %s\n", cmd.c_str());
  return 2;
}
