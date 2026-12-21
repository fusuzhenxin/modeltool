/* Identity evidence, answer accuracy and protocol compatibility are independent. */
const ReportQuality = {
  knownConfusion(section) {
    const pair = ["gpt-6-astra", "gpt-6.1-sol"];
    return !!section && section.claimed !== section.prediction && pair.includes(section.claimed) && pair.includes(section.prediction);
  },
  identityLabels: { untested: "未测指纹", inconclusive: "暂无法判断", consistent: "指纹相符", mismatch: "指纹更接近其他型号", related: "指纹相近" },
  identityReasonLabels: { unsupported: "宣称型号未覆盖", no_baseline: "宣称型号未覆盖", insufficient_samples: "样本不足，暂无法判断", close_candidates: "候选接近，建议复测", low_support: "候选支持不足，建议复测", manual_source: "手动回答，仅供参考", reference_only: "示例基准，仅供参考", claimed_missing: "未填写宣称型号", invalid_evidence: "结果信息不足", not_model: "不像语言模型回答", unscorable: "本次回答暂不可评分", combined_reference_match: "指纹相符（组合）" },
  identityLabel(identity) { return ReportQuality.identityReasonLabels[identity?.reason] || ReportQuality.identityLabels[identity?.status] || "未测指纹"; },
  identityColor(identity) {
    const reason={close_candidates:'close',insufficient_samples:'samples',unsupported:'uncovered',no_baseline:'uncovered',manual_source:'reference',reference_only:'reference'};
    const status={consistent:'match',mismatch:'different',related:'related',untested:'unmeasured'};
    return 'identity-color identity-tone-'+(reason[identity?.reason]||status[identity?.status]||'uncertain');
  },
  identityReasons: {
    untested: "本次没有进行模型指纹检测。",
    unsupported: "当前模型版本没有对应指纹基准，本次无法进行身份判断。",
    reference_only: "本次使用示例基准，仅作参考比对，不能据此确认模型身份。",
    closed_set_ranking: "本次为参考库内候选排名。即使置信度很高，也无法排除真实模型不在库中的情况，不能据此确认模型身份。",
    manual_source: "回答由手动粘贴提供，来源未经核验，仅展示候选供参考。",
    claimed_missing: "未填写宣称模型，只展示库内最接近的候选。",
    no_baseline: "宣称模型不在当前指纹库中，无法确认是否相符。",
    model_context_mismatch: "报告模型与指纹记录中的宣称型号不一致，需要核对检测配置。",
    insufficient_samples: "有效回答不足 3 份，请在相同条件下补足回答后复测。",
    invalid_evidence: "候选占比等必要证据缺失或无效，无法进行身份判断。",
    missing_attribution: "缺少新版算法的完整归因结论，不能仅凭候选占比判断。",
    conflicting_attribution: "算法接受的型号与第一候选不一致，需要核对原始检测结果。",
    outside_library: "未知或库外来源的可能性偏高，也可能受采样条件影响，未通过归因判定。",
    close_candidates: "候选模型之间区分度不足，现有证据无法可靠区分具体型号。",
    low_support: "第一候选的支持度不足，未通过本次判定条件。",
    attribution_rejected: "新版算法未通过归因判定，最近候选仅供参考。",
    known_confusion: "本次第一候选与宣称型号属于已知近亲组合（GPT-6 Astra / GPT-6.1 Sol），指纹特征相近；现有方法难以可靠区分这两个型号，不据此判为换模。",
    combined_reference_match: "本次指纹与宣称型号所属的合并参考项相符。GPT-6 Astra 和 GPT-6.1 Sol 共用这条参考指纹，当前样本无法区分两者。",
    candidate_match: "已完成至少三份有效回答，第一候选与宣称型号一致，并明显领先其他候选。这里的相符只表示参考库内的指纹特征相符。",
    candidate_mismatch: "已完成至少三份有效回答，第一候选明显领先，但与宣称型号不同。建议保持相同条件复测，核对接口的模型映射。",
    not_model: "本次数字序列不像语言模型回答，不展示候选占比，请按原题重新作答。",
    unscorable: "本次回答无法形成可评分的指纹，请按原题重新作答。",
    model_match: "本次指纹通过判定条件，并与宣称型号相符；仍需结合能力与接口检测结果观察。",
    model_mismatch: "本次指纹通过判定条件，但更接近其他型号，建议保持相同条件复测。"
  },
  protocolTitles: { ok: "功能正常", warn: "部分功能异常", bad: "多项功能异常", unknown: "未测接口功能" },
  fingerprint(section, model = "") {
    const conclude = (status, reason) => ({status, label: ReportQuality.identityLabel({status,reason}), reason,
      explanation: ReportQuality.identityReasons[reason], rule_version: 5});
    if (!section || typeof section !== "object" || Array.isArray(section)) return conclude("untested", "untested");
    const p = section.probability, second = section.runner_up ?? section.runner_up_probability ?? section.results?.[1]?.probability;
    const numeric = v => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1;
    if (section.coverage === "unsupported") return conclude("inconclusive", "unsupported");
    if (section.reference_only || section.engine === "one-token" || section.coverage === "sample") return conclude("inconclusive", "reference_only");
    if (section.method === "manual") return conclude("inconclusive", "manual_source");
    if (!section.claimed) return conclude("inconclusive", "claimed_missing");
    if (typeof section.claimed !== "string") return conclude("inconclusive", "invalid_evidence");
    if (section.known !== true && section.known !== 1) return conclude("inconclusive", "no_baseline");
    if (model && section.claimed !== model) return conclude("inconclusive", "model_context_mismatch");
    if (!Number.isInteger(section.used_outputs) || section.used_outputs < 3) return conclude("inconclusive", "insufficient_samples");
    if (section.engine === "lm-detector-v2") {
      if (['not_model','unscorable'].includes(section.decision)) return conclude('inconclusive',section.decision);
      if (section.decision !== 'ranking') return conclude('inconclusive','attribution_rejected');
      if (typeof section.prediction !== 'string' || !section.prediction || !numeric(p) || !numeric(second) || p < second) return conclude('inconclusive','invalid_evidence');
      if (p - second < .2 - 1e-12) return conclude('inconclusive','close_candidates');
      if (p < .8) return conclude('inconclusive','low_support');
      const baseline = section.baseline_model || (section.claimed === 'gpt-6.1-sol' ? 'gpt-6-astra' : section.claimed);
      const matched = baseline === section.prediction;
      if (matched && baseline === 'gpt-6-astra' && ['gpt-6-astra', 'gpt-6.1-sol'].includes(section.claimed))
        return conclude('related', 'combined_reference_match');
      const combinedModels = ['gpt-6-astra', 'gpt-6.1-sol'];
      if (combinedModels.includes(section.claimed) && combinedModels.includes(section.prediction))
        return conclude('related', 'known_confusion');
      return conclude(matched?'consistent':'mismatch',matched?'candidate_match':'candidate_mismatch');
    }
    if (typeof section.prediction !== "string" || !section.prediction || !numeric(p)) return conclude("inconclusive", "invalid_evidence");
    if (section.engine === "modeltrace-v6") {
      if (section.decision === "reject") {
        const reason = {outside_library_or_incompatible:"outside_library", insufficient_margin_over_rival:"close_candidates", below_absolute_probability_floor:"low_support"}[section.reject_reason];
        return conclude("inconclusive", typeof reason === "string" ? reason : "attribution_rejected");
      }
      if (section.decision !== "accept" || !section.accepted_model) return conclude("inconclusive", "missing_attribution");
      if (section.accepted_model !== section.prediction) return conclude("inconclusive", "conflicting_attribution");
      if (p <= 0) return conclude("inconclusive", "invalid_evidence");
    } else {
      if (section.decision != null && section.decision !== "accept") return conclude("inconclusive", "attribution_rejected");
      if (!numeric(second)) return conclude("inconclusive", "invalid_evidence");
      if (p < .8) return conclude("inconclusive", "low_support");
      if (p - second < .2) return conclude("inconclusive", "close_candidates");
    }
    if (ReportQuality.knownConfusion(section)) return conclude("related", "known_confusion");
    return section.claimed === section.prediction ? conclude("consistent", "model_match") : conclude("mismatch", "model_mismatch");
  },
  identity(report) {
    const section = report.sections?.find(s => s.kind === "trace");
    if (report.identity && ReportQuality.identityLabels[report.identity.status] && (!section || report.identity.rule_version >= 5))
      return { ...report.identity, label: ReportQuality.identityLabel(report.identity),
        explanation: ReportQuality.identityReasons[report.identity.reason] || report.identity.explanation || "" };
    return ReportQuality.fingerprint(section, report.model || report.claimed || "");
  },
  protocolTested(report) {
    if (report.protocol_tested != null) return !!report.protocol_tested;
    return !!report.sections?.some(s => s.kind === "relay") || ["protocol", "combined", "site_relay", "site_all"].includes(report.kind) ||
      (!report.kind && ["ok", "warn", "bad", "unknown"].includes(report.level));
  },
  protocolLevel(report) { return ReportQuality.protocolTested(report) ? report.level || "unknown" : "unknown"; },
  title(report) { return ReportQuality.protocolTested(report) ? ReportQuality.protocolTitles[report.level] || "功能情况暂无法判断" : report.title || "检测已完成"; },
  identityNote: "候选占比仅用于当前参考库内比较。指纹相符表示本轮特征与宣称型号的参考指纹一致。指纹相符（组合）表示与共享参考指纹一致，无法区分组合内的具体型号。更接近其他型号时请同条件复测。",
  ruleNote: "自动检测要求宣称型号在库、有至少 3 份有效回答、第一候选占比达到 80% 且领先第二名至少 20 个百分点。第一候选与宣称型号对应的独立参考项一致时，显示「指纹相符」。匹配共享参考项时，显示「指纹相符（组合）」。手动回答与示例基准仅供参考。历史 ModelTrace v6 使用自身归因规则。"
};
