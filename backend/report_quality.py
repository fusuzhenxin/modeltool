"""Keep identity evidence separate from task accuracy and protocol compatibility."""
import math

TRACE_SQL = """(SELECT json_object('projection_version',3,'claimed',json_extract(t.value,'$.claimed'),
    'baseline_model',json_extract(t.value,'$.baseline_model'),
    'known',json_extract(t.value,'$.known'),'prediction',json_extract(t.value,'$.prediction'),
    'prediction_name',json_extract(t.value,'$.prediction_name'),'probability',json_extract(t.value,'$.probability'),
    'runner_up',COALESCE(json_extract(t.value,'$.runner_up'),json_extract(t.value,'$.runner_up_probability'),json_extract(t.value,'$.results[1].probability')),
    'used_outputs',json_extract(t.value,'$.used_outputs'),
    'method',json_extract(t.value,'$.method'),'built_at',json_extract(t.value,'$.built_at'),
    'engine',json_extract(t.value,'$.engine'),'decision',json_extract(t.value,'$.decision'),
    'probability_scope',json_extract(t.value,'$.probability_scope'),
    'accepted_model',json_extract(t.value,'$.accepted_model'),'coverage',json_extract(t.value,'$.coverage'),
    'reference_only',json_extract(t.value,'$.reference_only'),'reject_reason',json_extract(t.value,'$.reject_reason'))
    FROM json_each(e.data,'$.result.sections') t WHERE json_extract(t.value,'$.kind')='trace' LIMIT 1)"""

IDENTITY_LABELS = {"untested": "未测指纹", "inconclusive": "暂无法判断",
                   "consistent": "指纹相符", "mismatch": "指纹更接近其他型号", "related": "指纹相近"}
IDENTITY_REASON_LABELS = {"unsupported": "宣称型号未覆盖", "no_baseline": "宣称型号未覆盖",
    "insufficient_samples": "样本不足，暂无法判断", "close_candidates": "候选接近，建议复测",
    "low_support": "候选支持不足，建议复测", "manual_source": "手动回答，仅供参考",
    "reference_only": "示例基准，仅供参考", "claimed_missing": "未填写宣称型号",
    "invalid_evidence": "结果信息不足", "not_model": "不像语言模型回答", "unscorable": "本次回答暂不可评分",
    "combined_reference_match": "指纹相符（组合）"}
IDENTITY_REASONS = {
    "untested": "本次没有进行模型指纹检测。",
    "unsupported": "当前模型版本没有对应指纹基准，本次无法进行身份判断。",
    "reference_only": "本次使用示例基准，仅作参考比对，不能据此确认模型身份。",
    "closed_set_ranking": "本次为参考库内候选排名。即使置信度很高，也无法排除真实模型不在库中的情况，不能据此确认模型身份。",
    "manual_source": "回答由手动粘贴提供，来源未经核验，仅展示候选供参考。",
    "claimed_missing": "未填写宣称模型，只展示库内最接近的候选。",
    "no_baseline": "宣称模型不在当前指纹库中，无法确认是否相符。",
    "model_context_mismatch": "报告模型与指纹记录中的宣称型号不一致，需要核对检测配置。",
    "insufficient_samples": "有效回答不足 3 份，请在相同条件下补足回答后复测。",
    "invalid_evidence": "候选占比等必要证据缺失或无效，无法进行身份判断。",
    "missing_attribution": "缺少新版算法的完整归因结论，不能仅凭候选占比判断。",
    "conflicting_attribution": "算法接受的型号与第一候选不一致，需要核对原始检测结果。",
    "outside_library": "未知或库外来源的可能性偏高，也可能受采样条件影响，未通过归因判定。",
    "close_candidates": "候选模型之间区分度不足，现有证据无法可靠区分具体型号。",
    "low_support": "第一候选的支持度不足，未通过本次判定条件。",
    "attribution_rejected": "新版算法未通过归因判定，最近候选仅供参考。",
    "known_confusion": "本次第一候选与宣称型号属于已知近亲组合（GPT-6 Astra / GPT-6.1 Sol），指纹特征相近；现有方法难以可靠区分这两个型号，不据此判为换模。",
    "combined_reference_match": "本次指纹与宣称型号所属的合并参考项相符。GPT-6 Astra 和 GPT-6.1 Sol 共用这条参考指纹，当前样本无法区分两者。",
    "candidate_match": "已完成至少三份有效回答，第一候选与宣称型号一致，并明显领先其他候选。这里的相符只表示参考库内的指纹特征相符。",
    "candidate_mismatch": "已完成至少三份有效回答，第一候选明显领先，但与宣称型号不同。建议保持相同条件复测，核对接口的模型映射。",
    "not_model": "本次数字序列不像语言模型回答，不展示候选占比，请按原题重新作答。",
    "unscorable": "本次回答无法形成可评分的指纹，请按原题重新作答。",
    "model_match": "本次指纹通过判定条件，并与宣称型号相符；仍需结合能力与接口检测结果观察。",
    "model_mismatch": "本次指纹通过判定条件，但更接近其他型号，建议保持相同条件复测。",
}
PROTOCOL_TITLES = {"ok": "功能正常", "warn": "部分功能异常",
                   "bad": "多项功能异常", "unknown": "未测接口功能"}


def fingerprint(section, model=""):
    status = "untested" if not isinstance(section, dict) else "inconclusive"
    result = {}
    def conclude(status, reason):
        return result | {"status": status, "label": IDENTITY_REASON_LABELS.get(reason, IDENTITY_LABELS[status]), "reason": reason,
                         "explanation": IDENTITY_REASONS[reason], "rule_version": 5}
    if status == "untested":
        return conclude(status, "untested")
    for key in ("claimed", "prediction", "prediction_name", "used_outputs", "built_at"):
        result[key] = section.get(key)
    p = section.get("probability")
    second = section.get("runner_up")
    if second is None:
        second = section.get("runner_up_probability")
    if second is None:
        candidates = section.get("results") or []
        second = candidates[1].get("probability") if isinstance(candidates, list) and len(candidates) > 1 and isinstance(candidates[1], dict) else None
    numeric = lambda v: type(v) in (float, int) and math.isfinite(v) and 0 <= v <= 1
    enough = type(section.get("used_outputs")) is int and section["used_outputs"] >= 3
    result['probability'] = p if enough and numeric(p) and section.get('decision') not in ('not_model', 'unscorable') else None
    if section.get("coverage") == "unsupported":
        return conclude("inconclusive", "unsupported")
    if section.get("reference_only") or section.get("engine") == "one-token" or section.get("coverage") == "sample":
        return conclude("inconclusive", "reference_only")
    if section.get("method") == "manual":
        return conclude("inconclusive", "manual_source")
    if not section.get("claimed"):
        return conclude("inconclusive", "claimed_missing")
    if not isinstance(section["claimed"], str):
        return conclude("inconclusive", "invalid_evidence")
    if section.get("known") not in (True, 1):
        return conclude("inconclusive", "no_baseline")
    if model and section["claimed"] != model:
        return conclude("inconclusive", "model_context_mismatch")
    if not enough:
        return conclude("inconclusive", "insufficient_samples")
    if section.get("engine") == "lm-detector-v2":
        decision = section.get('decision')
        if decision in ('not_model', 'unscorable'):
            return conclude('inconclusive', decision)
        if decision != 'ranking':
            return conclude('inconclusive', 'attribution_rejected')
        if not isinstance(section.get('prediction'), str) or not section['prediction'] or not numeric(p) or not numeric(second) or p < second:
            return conclude('inconclusive', 'invalid_evidence')
        if p - second < .2 - 1e-12:
            return conclude('inconclusive', 'close_candidates')
        if p < .8:
            return conclude('inconclusive', 'low_support')
        claimed, prediction = section['claimed'], section['prediction']
        baseline = section.get('baseline_model') or ('gpt-6-astra' if claimed == 'gpt-6.1-sol' else claimed)
        matched = baseline == prediction
        pair = {'gpt-6-astra', 'gpt-6.1-sol'}
        if matched and baseline == 'gpt-6-astra' and claimed in pair:
            return conclude('related', 'combined_reference_match')
        if claimed in pair and prediction in pair:
            return conclude('related', 'known_confusion')
        return conclude('consistent' if matched else 'mismatch', 'candidate_match' if matched else 'candidate_mismatch')
    if not isinstance(section.get("prediction"), str) or not section["prediction"] or not numeric(p):
        return conclude("inconclusive", "invalid_evidence")
    if section.get("engine") == "modeltrace-v6":
        if section.get("decision") == "reject":
            reason = {"outside_library_or_incompatible": "outside_library",
                      "insufficient_margin_over_rival": "close_candidates",
                      "below_absolute_probability_floor": "low_support"}.get(section.get("reject_reason"), "attribution_rejected")
            return conclude("inconclusive", reason)
        if section.get("decision") != "accept" or not section.get("accepted_model"):
            return conclude("inconclusive", "missing_attribution")
        if section["accepted_model"] != section["prediction"]:
            return conclude("inconclusive", "conflicting_attribution")
        if p <= 0:
            return conclude("inconclusive", "invalid_evidence")
        # v6 already applies its calibrated support, rival and unknown-source gates.
    else:
        # Preserve the old display rule for reports without a v6 attribution decision.
        if section.get("decision") not in (None, "accept"):
            return conclude("inconclusive", "attribution_rejected")
        if not numeric(second):
            return conclude("inconclusive", "invalid_evidence")
        if p < .8:
            return conclude("inconclusive", "low_support")
        if p - second < .2:
            return conclude("inconclusive", "close_candidates")
    pair = {"gpt-6-astra", "gpt-6.1-sol"}
    if section["claimed"] != section["prediction"] and section["claimed"] in pair and section["prediction"] in pair:
        return conclude("related", "known_confusion")
    matched = section["claimed"] == section["prediction"]
    return conclude("consistent" if matched else "mismatch", "model_match" if matched else "model_mismatch")


def compatibility_tested(result):
    if result.get("protocol_tested") is not None:
        return bool(result["protocol_tested"])
    kind = result.get("kind")
    return (any(s.get("kind") == "relay" for s in result.get("sections", []))
            or kind in ("protocol", "combined", "site_relay", "site_all")
            or not kind and result.get("level") in ("ok", "warn", "bad", "unknown"))


def normalize_report(result, trace=None):
    """Read-time projection: historical answers and measurements stay unchanged."""
    result = dict(result)
    if trace is None:
        trace = next((s for s in result.get("sections", []) if s.get("kind") == "trace"), None)
    result["identity"] = fingerprint(trace, result.get("model", ""))
    result["protocol_tested"] = compatibility_tested(result)
    if result["protocol_tested"]:
        result["title"] = PROTOCOL_TITLES.get(result.get("level"), "功能情况暂无法判断")
        result["summary"] = "接口功能只反映协议、参数与响应行为，不判断模型是否被替换。能力与指纹结果分别展示。"
    result["sections"] = [dict(s, title=PROTOCOL_TITLES.get(s.get("level"), "功能情况暂无法判断"),
                               summary="协议与参数兼容性检查，不能据此判断模型身份。")
                          if s.get("kind") == "relay" else s for s in result.get("sections", [])]
    replacements = {"未见掺水": PROTOCOL_TITLES["ok"], "疑似掺水": PROTOCOL_TITLES["warn"], "明显掺水": PROTOCOL_TITLES["bad"]}
    if result.get("findings"):
        result["findings"] = [next((text.replace(old, new) for old, new in replacements.items() if old in text), text)
                              if isinstance(text, str) else text for text in result["findings"]]
    return result
