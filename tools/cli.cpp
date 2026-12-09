// Command-line front-end for gmm_hmm: reads a numeric CSV matrix and emits
// machine-readable JSON with fitted parameters, labels / posteriors and the
// likelihood history.  This gives external verifiers (and the QC workflow) a
// dependency-free black-box surface, e.g. for scale-invariance checks:
//
//   gmm_hmm_cli gmm --csv data.csv  --k 3 > a.json
//   gmm_hmm_cli gmm --csv data_mm.csv --k 3 > b.json
//
// Subcommands:
//   gmm  [options]   fit a Gaussian mixture to rows=samples, cols=features
//   hmm  [options]  fit a Gaussian HMM to one sequence (rows=time steps) and
//                   report smoothed posteriors + Viterbi path
//
// Options: --csv PATH (required), --k K (default 3), --iter N (default 200/100),
//          --seed S, --tol T, --n-init N (gmm only, default 6), --out PATH
//          (write JSON to file instead of stdout)
#include <gmm_hmm/gmm_hmm.hpp>

#include <iomanip>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <vector>

using namespace gmh;

namespace {

struct Args {
    std::string csv;
    std::string out;
    int k = 3;
    int iter = -1;
    int n_init = 6;
    std::uint64_t seed = 20261210ULL;
    double tol = -1.0;
};

Args parseArgs(int argc, char** argv) {
    Args a;
    for (int i = 2; i < argc; ++i) {
        std::string arg = argv[i];
        auto value_after = [&](const std::string& key) -> std::string {
            const std::string prefix = key + "=";
            if (arg.rfind(prefix, 0) == 0) return arg.substr(prefix.size());
            if (arg == key) {
                if (i + 1 >= argc) throw std::runtime_error("missing value for " + key);
                return std::string(argv[++i]);
            }
            return std::string();
        };
        std::string v;
        if ((v = value_after("--csv")) != "") a.csv = v;
        else if ((v = value_after("--out")) != "") a.out = v;
        else if ((v = value_after("--k")) != "") a.k = std::stoi(v);
        else if ((v = value_after("--iter")) != "") a.iter = std::stoi(v);
        else if ((v = value_after("--n-init")) != "") a.n_init = std::stoi(v);
        else if ((v = value_after("--seed")) != "") a.seed = std::stoull(v);
        else if ((v = value_after("--tol")) != "") a.tol = std::stod(v);
        else throw std::runtime_error("unknown argument: " + arg);
    }
    if (a.csv.empty()) throw std::runtime_error("missing required --csv PATH");
    if (a.k < 1) throw std::runtime_error("--k must be >= 1");
    return a;
}

std::string num(double x) {
    std::ostringstream os;
    os << std::setprecision(17) << x;
    return os.str();
}

template <class T>
std::string jsonArray1D(const std::vector<T>& v) {
    std::ostringstream os;
    os << '[';
    for (std::size_t i = 0; i < v.size(); ++i) {
        if (i) os << ',';
        if constexpr (std::is_floating_point_v<T>) os << num(static_cast<double>(v[i]));
        else os << v[i];
    }
    os << ']';
    return os.str();
}

std::string jsonMatrix2D(const Matrix& M) {
    std::ostringstream os;
    os << '[';
    for (int i = 0; i < M.rows(); ++i) {
        if (i) os << ',';
        os << '[';
        for (int j = 0; j < M.cols(); ++j) {
            if (j) os << ',';
            os << num(M(i, j));
        }
        os << ']';
    }
    os << ']';
    return os.str();
}

std::string jsonCovariances(const std::vector<Matrix>& covs) {
    std::ostringstream os;
    os << '[';
    for (std::size_t k = 0; k < covs.size(); ++k) {
        if (k) os << ',';
        os << jsonMatrix2D(covs[k]);
    }
    os << ']';
    return os.str();
}

int writeOutput(const Args& args, const std::string& json) {
    if (args.out.empty()) {
        std::cout << json << '\n';
        return 0;
    }
    std::ofstream out(args.out);
    if (!out) {
        std::cerr << "gmm_hmm_cli: cannot write " << args.out << '\n';
        return 2;
    }
    out << json << '\n';
    return 0;
}

// Convert vector<vector<double>> means to a Matrix for JSON.
Matrix MatrixFromMeans(const std::vector<std::vector<double>>& means) {
    if (means.empty()) return Matrix(0, 0);
    Matrix M(static_cast<int>(means.size()), static_cast<int>(means[0].size()));
    for (int k = 0; k < M.rows(); ++k)
        for (int j = 0; j < M.cols(); ++j) M(k, j) = means[static_cast<std::size_t>(k)][static_cast<std::size_t>(j)];
    return M;
}

int runGmm(const Args& args) {
    Matrix X = readCsvMatrix(args.csv);
    GmmOptions opt;
    opt.k = args.k;
    opt.n_init = args.n_init;
    opt.seed = args.seed;
    if (args.iter >= 0) opt.max_iter = args.iter;
    if (args.tol >= 0.0) opt.tolerance = args.tol;

    GaussianMixture model(opt);
    model.fit(X);
    Matrix R = model.responsibilities(X);
    std::vector<int> labels = model.predict(X);

    std::ostringstream j;
    j << '{';
    j << "\"ok\":true,\"model\":\"gmm\",";
    j << "\"n\":" << X.rows() << ",\"d\":" << X.cols() << ",\"k\":" << model.k() << ',';
    j << "\"iterations\":" << model.iterations() << ',';
    j << "\"converged\":" << (model.converged() ? "true" : "false") << ',';
    j << "\"loglik\":" << num(model.logLikelihood(X)) << ',';
    j << "\"loglik_standardized\":" << num(model.logLikelihoodStandardized(X)) << ',';
    j << "\"max_norm_error\":" << num(model.lastNormalizationError()) << ',';
    j << "\"ll_history\":" << jsonArray1D(model.logLikelihoodHistory()) << ',';
    j << "\"ll_history_standardized\":" << jsonArray1D(model.logLikelihoodHistoryStandardized()) << ',';
    j << "\"weights\":" << jsonArray1D(model.weights()) << ',';
    j << "\"means\":" << jsonMatrix2D(MatrixFromMeans(model.means())) << ',';
    j << "\"covariances\":" << jsonCovariances(model.covariances()) << ',';
    j << "\"labels\":" << jsonArray1D(labels) << ',';
    j << "\"responsibilities\":" << jsonMatrix2D(R);
    j << '}';
    return writeOutput(args, j.str());
}

int runHmm(const Args& args) {
    Matrix X = readCsvMatrix(args.csv);
    HmmOptions opt;
    opt.k = args.k;
    opt.seed = args.seed;
    if (args.iter >= 0) opt.max_iter = args.iter;
    if (args.tol >= 0.0) opt.tolerance = args.tol;

    GaussianHMM hmm;
    hmm.fit(X, opt);
    HmmPosterior post = hmm.forwardBackward(X);
    std::vector<int> path = hmm.viterbi(X);

    Matrix means(hmm.states(), hmm.dimension());
    for (int k = 0; k < hmm.states(); ++k)
        for (int j = 0; j < hmm.dimension(); ++j)
            means(k, j) = hmm.emissions()[static_cast<std::size_t>(k)].mean[static_cast<std::size_t>(j)];

    std::ostringstream j;
    j << '{';
    j << "\"ok\":true,\"model\":\"hmm\",";
    j << "\"t\":" << X.rows() << ",\"d\":" << X.cols() << ",\"k\":" << hmm.states() << ',';
    j << "\"iterations\":" << hmm.iterations() << ',';
    j << "\"converged\":" << (hmm.converged() ? "true" : "false") << ',';
    j << "\"loglik\":" << num(post.log_likelihood) << ',';
    j << "\"loglik_input_units\":" << num(hmm.logLikelihood(X)) << ',';
    j << "\"max_norm_error\":" << num(post.max_normalization_error) << ',';
    j << "\"ll_history\":" << jsonArray1D(hmm.logLikelihoodHistory()) << ',';
    j << "\"start\":" << jsonArray1D(hmm.startProbability()) << ',';
    j << "\"transition\":" << jsonMatrix2D(hmm.transition()) << ',';
    j << "\"means\":" << jsonMatrix2D(means) << ',';
    j << "\"covariances\":" << jsonCovariances(
          [&] {
              std::vector<Matrix> covs;
              covs.reserve(static_cast<std::size_t>(hmm.states()));
              for (const auto& e : hmm.emissions()) covs.push_back(e.cov);
              return covs;
          }()) << ',';
    j << "\"gamma\":" << jsonMatrix2D(post.gamma) << ',';
    j << "\"viterbi\":" << jsonArray1D(path);
    j << '}';
    return writeOutput(args, j.str());
}

void usage() {
    std::cerr <<
        "usage:\n"
        "  gmm_hmm_cli gmm --csv FILE [--k K] [--n-init N] [--iter N] [--seed S] [--tol T] [--out FILE]\n"
        "  gmm_hmm_cli hmm --csv FILE [--k K] [--iter N] [--seed S] [--tol T] [--out FILE]\n";
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 2) {
        usage();
        return 2;
    }
    const std::string sub = argv[1];
    try {
        Args args = parseArgs(argc, argv);
        if (sub == "gmm") return runGmm(args);
        if (sub == "hmm") return runHmm(args);
        std::cerr << "gmm_hmm_cli: unknown subcommand '" << sub << "'\n";
        usage();
        return 2;
    } catch (const std::exception& e) {
        std::cerr << "gmm_hmm_cli: " << e.what() << '\n';
        return 2;
    }
}
