import type { ContractExtraction } from '../extraction/contract-schema.js';
import type {
  ReportPoint,
  ReviewDecision,
  ReviewDraft,
  ReviewReport,
} from './review-types.js';

export const REPORT_DISCLAIMER =
  'Parecer preliminar com base no CTN, na LC 214/2025 e na LC 227/2026, revisado pela pessoa indicada. Não substitui a análise de quem responde pelo parecer final.';

export function contractSummary(
  extraction: ContractExtraction,
): ReviewDraft['contract'] {
  return {
    number: extraction.contractNumber,
    subject: extraction.subject,
    parties: extraction.parties.map((p) => ({ name: p.name, role: p.role })),
    totalValue: extraction.totalValue,
    startDate: extraction.startDate,
    endDate: extraction.endDate,
  };
}

/**
 * What is wrong with a decision for this draft, in words the reviewer can
 * act on; empty when it can be applied. Every point needs exactly one
 * decision, and an edit needs its text.
 */
export function decisionProblems(
  draft: ReviewDraft,
  decision: ReviewDecision,
): string[] {
  const problems: string[] = [];
  const ids = new Set(draft.points.map((p) => p.id));
  const seen = new Set<string>();
  for (const d of decision.decisions) {
    if (!ids.has(d.pointId)) problems.push(`Unknown point: ${d.pointId}.`);
    if (seen.has(d.pointId)) {
      problems.push(`Point ${d.pointId} has more than one decision.`);
    }
    seen.add(d.pointId);
    if (d.decision === 'edit' && !d.text) {
      problems.push(`Point ${d.pointId} is edited but has no text.`);
    }
  }
  for (const id of ids) {
    if (!seen.has(id)) problems.push(`Point ${id} has no decision.`);
  }
  return problems;
}

/** The final report: only the points approved or edited, with who reviewed. */
export function buildReport(
  draft: ReviewDraft,
  decision: ReviewDecision,
  reviewedAt: string,
): ReviewReport {
  const byId = new Map(decision.decisions.map((d) => [d.pointId, d]));
  const points: ReportPoint[] = [];
  let discarded = 0;
  for (const p of draft.points) {
    const d = byId.get(p.id);
    if (!d || d.decision === 'discard') {
      discarded++;
      continue;
    }
    const edited = d.decision === 'edit';
    points.push({
      id: p.id,
      topic: p.topic,
      ...(p.tax ? { tax: p.tax } : {}),
      basis: p.basis,
      question: p.question,
      text: edited ? d.text! : p.text,
      edited,
      provisions: p.provisions,
      sources: p.sources,
    });
  }
  const report = {
    reviewer: decision.reviewer,
    reviewedAt,
    contract: draft.contract,
    points,
    discarded,
    note: decision.note ?? null,
    disclaimer: REPORT_DISCLAIMER,
  };
  return { ...report, markdown: reportMarkdown(report) };
}

const ROLES: Record<string, string> = {
  client: 'contratante',
  provider: 'contratada',
  intervening: 'interveniente',
  other: 'outra parte',
};

function money(value: ReviewDraft['contract']['totalValue']) {
  if (!value) return 'não informado';
  return value.currency === 'BRL'
    ? value.amount.toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      })
    : `${value.amount} ${value.currency}`;
}

/** "2026-11-06" as "06/11/2026". */
function brDate(iso: string | null): string | null {
  const m = iso ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso) : null;
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

export function reportMarkdown(report: Omit<ReviewReport, 'markdown'>) {
  const c = report.contract;
  const lines = [
    `# Revisão tributária${c.number ? ` do contrato ${c.number}` : ''}`,
    '',
    `**Objeto:** ${c.subject}`,
    '',
    ...c.parties.map(
      (p) => `- ${p.name}${p.role ? ` (${ROLES[p.role] ?? p.role})` : ''}`,
    ),
    '',
    `**Valor total:** ${money(c.totalValue)}  `,
    `**Vigência:** ${
      c.startDate || c.endDate
        ? `${brDate(c.startDate) ?? 'não informado'} a ${brDate(c.endDate) ?? 'não informado'}`
        : 'não informada'
    }`,
    '',
    `Revisado por ${report.reviewer} em ${brDate(report.reviewedAt.slice(0, 10))}.`,
    '',
  ];
  report.points.forEach((p, i) => {
    lines.push(`## ${i + 1}. ${p.basis}`, '');
    if (p.question) lines.push(`*${p.question}*`, '');
    lines.push(p.text, '');
    if (p.provisions.length > 0) {
      lines.push(`Dispositivos: ${p.provisions.join('; ')}.`, '');
    }
    if (p.edited) lines.push('_Texto corrigido na revisão._', '');
  });
  if (report.points.length === 0) {
    lines.push('Nenhum ponto foi mantido na revisão.', '');
  }
  if (report.discarded > 0) {
    lines.push(`Pontos descartados na revisão: ${report.discarded}.`, '');
  }
  if (report.note) lines.push(`**Observação:** ${report.note}`, '');
  lines.push('---', '', report.disclaimer, '');
  return lines.join('\n');
}
