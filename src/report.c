/*
 * report.c — 核对报告的中文文本与 JSON 输出
 */
#include "ruga_internal.h"

void ruga_json_write_escaped(FILE *out, const char *s) {
    if (!s) { fputs("null", out); return; }
    fputc('"', out);
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
        switch (*p) {
        case '"':  fputs("\\\"", out); break;
        case '\\': fputs("\\\\", out); break;
        case '\b': fputs("\\b", out); break;
        case '\f': fputs("\\f", out); break;
        case '\n': fputs("\\n", out); break;
        case '\r': fputs("\\r", out); break;
        case '\t': fputs("\\t", out); break;
        default:
            if (*p < 0x20) fprintf(out, "\\u%04x", *p);
            else fputc((int)*p, out); /* UTF-8 原样输出 */
        }
    }
    fputc('"', out);
}

void ruga_diag_human_line(FILE *out, const ruga_diag *d) {
    char msg[1024];
    ruga_diag_message(d, msg, sizeof msg);
    fprintf(out, "    - [%s] %s\n", ruga_diag_code_name(d->code), msg);
}

static void diag_json(FILE *out, const ruga_diag *d, int comma) {
    char msg[1024];
    ruga_diag_message(d, msg, sizeof msg);
    fprintf(out,
            "{\"code\":\"%s\",\"message\":", ruga_diag_code_name(d->code));
    ruga_json_write_escaped(out, msg);
    fprintf(out,
            ",\"offset\":%llu,\"end\":%llu,\"rec_id\":%llu,"
            "\"args\":[%llu,%llu,%llu]}%s",
            (unsigned long long)d->offset, (unsigned long long)d->end,
            (unsigned long long)d->rec_id,
            (unsigned long long)d->arg0, (unsigned long long)d->arg1,
            (unsigned long long)d->arg2, comma ? "," : "");
}

static void diag_list_json(FILE *out, const ruga_diag_list *l) {
    fputc('[', out);
    for (size_t i = 0; i < l->count; ++i)
        diag_json(out, &l->items[i], i + 1 < l->count);
    fputc(']', out);
}

void ruga_version_human(FILE *out, const ruga_version_report *vr, int indent) {
    const char *pad = indent >= 2 ? "    " : "  ";
    const char *kind = vr->kind == RUGA_REC_BASE ? "原样"
                     : vr->kind == RUGA_REC_PATCH ? "补版" : "版本";
    fprintf(out, "%s【%s】%s #%llu", pad, vr->trusted ? "可信" : "不可信",
            kind, (unsigned long long)vr->id);
    if (vr->name && *vr->name) fprintf(out, " 「%s」", vr->name);
    fprintf(out, "\n");
    fprintf(out, "%s  记录范围 [%llu,%llu)", pad,
            (unsigned long long)vr->range_off, (unsigned long long)vr->range_end);
    if (vr->kind == RUGA_REC_PATCH) {
        fprintf(out, "  变更 #%llu  根原样 #%llu",
                (unsigned long long)vr->change_ref,
                (unsigned long long)vr->root_base_id);
        if (vr->chain_len) {
            fputs("  来源链 [", out);
            for (size_t i = 0; i < vr->chain_len; ++i) {
                if (i) fputs(" -> ", out);
                fprintf(out, "#%llu", (unsigned long long)vr->chain[i]);
            }
            fputc(']', out);
        }
    }
    fputc('\n', out);
    if (vr->note && *vr->note)
        fprintf(out, "%s  说明: %s\n", pad, vr->note);
    for (size_t i = 0; i < vr->diags.count; ++i)
        ruga_diag_human_line(out, &vr->diags.items[i]);
}

void ruga_version_json(FILE *out, const ruga_version_report *vr) {
    const char *kind = vr->kind == RUGA_REC_BASE ? "base"
                     : vr->kind == RUGA_REC_PATCH ? "patch" : "unknown";
    fprintf(out,
            "{\"id\":%llu,\"kind\":\"%s\",\"kind_code\":%u,"
            "\"pattern_id\":%llu,\"change_id\":%llu,\"name\":",
            (unsigned long long)vr->id, kind, (unsigned)vr->kind,
            (unsigned long long)vr->pattern_ref,
            (unsigned long long)vr->change_ref);
    ruga_json_write_escaped(out, vr->name);
    fputs(",\"note\":", out);
    ruga_json_write_escaped(out, vr->note);
    fprintf(out,
            ",\"trusted\":%s,\"range\":[%llu,%llu],\"root_base_id\":%llu,"
            "\"chain\":[",
            vr->trusted ? "true" : "false",
            (unsigned long long)vr->range_off, (unsigned long long)vr->range_end,
            (unsigned long long)vr->root_base_id);
    for (size_t i = 0; i < vr->chain_len; ++i) {
        if (i) fputc(',', out);
        fprintf(out, "%llu", (unsigned long long)vr->chain[i]);
    }
    fputs("],\"diagnostics\":", out);
    diag_list_json(out, &vr->diags);
    fputc('}', out);
}

void ruga_report_human(FILE *out, const ruga_report *rep) {
    fputs("────────────────────────────────────────────────────────────\n", out);
    fprintf(out, "文件大小: %llu 字节\n", (unsigned long long)rep->file_size);
    fprintf(out, "记录计数: 花样 %zu / 原样 %zu / 变更 %zu / 补版 %zu / 说明 %zu / 其它 %zu\n",
            rep->count_pattern, rep->count_base, rep->count_change,
            rep->count_patch, rep->count_note, rep->count_other);
    fputs("索引状态: ", out);
    if (rep->index_state == 0) fputs("完好，条目与物理记录一致\n", out);
    else if (rep->index_state == 1) fputs("缺失（已按记录流逐帧扫描）\n", out);
    else fputs("损坏或不可信（已按记录流逐帧扫描兜底）\n", out);

    if (rep->index_diags.count) {
        fputs("\n[索引诊断]\n", out);
        for (size_t i = 0; i < rep->index_diags.count; ++i)
            ruga_diag_human_line(out, &rep->index_diags.items[i]);
    }
    if (rep->scan_diags.count) {
        fputs("\n[记录流诊断]\n", out);
        for (size_t i = 0; i < rep->scan_diags.count; ++i)
            ruga_diag_human_line(out, &rep->scan_diags.items[i]);
    }

    fputs("\n[逐版核对]\n", out);
    if (rep->version_count == 0) fputs("  （档中没有可识别的原样/补版版本）\n", out);
    for (size_t i = 0; i < rep->version_count; ++i)
        ruga_version_human(out, &rep->versions[i], 0);

    fputs("\n────────────────────────────────────────────────────────────\n", out);
    fprintf(out, "结论：可交付版本 %zu 个，不可交付版本 %zu 个。\n",
            rep->trusted_count, rep->version_count - rep->trusted_count);
    if (rep->trusted_count) {
        fputs("  还能信: ", out);
        int first = 1;
        for (size_t i = 0; i < rep->version_count; ++i) {
            const ruga_version_report *v = &rep->versions[i];
            if (!v->trusted) continue;
            if (!first) fputs(" ", out);
            fprintf(out, "#%llu(%s)", (unsigned long long)v->id,
                    v->kind == RUGA_REC_BASE ? "原样" : "补版");
            first = 0;
        }
        fputc('\n', out);
    }
    size_t bad = rep->version_count - rep->trusted_count;
    if (bad) {
        fputs("  不能交付: ", out);
        int first = 1;
        for (size_t i = 0; i < rep->version_count; ++i) {
            const ruga_version_report *v = &rep->versions[i];
            if (v->trusted) continue;
            if (!first) fputs(" ", out);
            const char *code = v->diags.count
                ? ruga_diag_code_name(v->diags.items[0].code) : "UNKNOWN";
            fprintf(out, "#%llu(%s)", (unsigned long long)v->id, code);
            first = 0;
        }
        fputc('\n', out);
    }
}

void ruga_report_json(FILE *out, const ruga_report *rep) {
    fputs("{\n  \"tool\": \"ruga\", \"format\": \"RUGAv1\",\n", out);
    fprintf(out, "  \"file_size\": %llu,\n", (unsigned long long)rep->file_size);
    const char *ist = rep->index_state == 0 ? "ok"
                    : rep->index_state == 1 ? "missing" : "corrupt";
    fprintf(out, "  \"index_state\": \"%s\",\n", ist);
    fprintf(out,
            "  \"counts\": {\"pattern\": %zu, \"base\": %zu, \"change\": %zu, "
            "\"patch\": %zu, \"note\": %zu, \"other\": %zu},\n",
            rep->count_pattern, rep->count_base, rep->count_change,
            rep->count_patch, rep->count_note, rep->count_other);
    fputs("  \"index_diagnostics\": ", out);
    diag_list_json(out, &rep->index_diags);
    fputs(",\n  \"scan_diagnostics\": ", out);
    diag_list_json(out, &rep->scan_diags);
    fputs(",\n  \"versions\": [\n", out);
    for (size_t i = 0; i < rep->version_count; ++i) {
        fputs("    ", out);
        ruga_version_json(out, &rep->versions[i]);
        if (i + 1 < rep->version_count) fputc(',', out);
        fputc('\n', out);
    }
    fputs("  ],\n  \"trusted_ids\": [", out);
    int first = 1;
    for (size_t i = 0; i < rep->version_count; ++i)
        if (rep->versions[i].trusted) {
            if (!first) fputc(',', out);
            fprintf(out, "%llu", (unsigned long long)rep->versions[i].id);
            first = 0;
        }
    fputs("],\n  \"untrusted_ids\": [", out);
    first = 1;
    for (size_t i = 0; i < rep->version_count; ++i)
        if (!rep->versions[i].trusted) {
            if (!first) fputc(',', out);
            fprintf(out, "%llu", (unsigned long long)rep->versions[i].id);
            first = 0;
        }
    fputs("]\n}\n", out);
}
