import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

// =====================================================================
// Avisos gerais, falhas de push e uso da IA do assistente.
// Depende de supabase/notificacoes_e_assistente.sql.
// =====================================================================

type Notify = (text: string) => void;
type NotifyError = (error: unknown) => void;

const SQL_FILE = 'supabase/notificacoes_e_assistente.sql';

function missingSetup(error: { code?: string; message?: string } | null | undefined) {
  if (!error) return false;
  return ['PGRST202', 'PGRST205', '42883', '42P01'].includes(error.code ?? '')
    || /could not find the function|does not exist/i.test(error.message ?? '');
}

function SetupNotice() {
  return (
    <div className="adm-setup">
      <b>Falta criar as tabelas e funções no Supabase.</b>
      <span>Rode o arquivo <code>{SQL_FILE}</code> no SQL Editor do Supabase e recarregue esta página.</span>
    </div>
  );
}

function fmtDateTime(value: string | null | undefined) {
  if (!value) return '—';
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

// Os callbacks do App mudam a cada render; guardamos o mais recente num ref
// para não recriar os carregamentos (e não entrar em laço de requisições).
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

const num = (n: unknown) => Number(n ?? 0).toLocaleString('pt-BR');

// ---------------------------------------------------------------------
// Uso da IA (Gemini) — card no topo do menu Suporte
// ---------------------------------------------------------------------

interface UsageConfig {
  limite_por_minuto: number;
  limite_por_dia: number;
  limite_tokens_minuto: number;
  limite_usuario_minuto: number;
}

interface UsageData {
  config: UsageConfig | null;
  reinicia_em: string;
  hoje: {
    requisicoes: number; conversas: number; sucesso: number; erros: number;
    audios: number; tokens_entrada: number; tokens_saida: number; usuarios: number;
  };
  ultimo_minuto: { requisicoes: number; tokens: number };
  dias: { dia: string; requisicoes: number; erros: number }[];
  mes: { requisicoes: number; tokens: number };
  ultimos_erros: { criado_em: string; modelo: string | null; http_status: number | null; erro: string | null }[];
  modelo_atual: string | null;
}

export function AssistantUsageCard({ supabase, onSuccess, onError }: {
  supabase: SupabaseClient; onSuccess: Notify; onError: NotifyError;
}) {
  const [usage, setUsage] = useState<UsageData | null>(null);
  const [missing, setMissing] = useState(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<UsageConfig | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_assistente_uso');
    if (error) {
      if (missingSetup(error)) setMissing(true);
      return;
    }
    setMissing(false);
    setUsage(data as UsageData);
  }, [supabase]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  async function saveLimits(event: React.FormEvent) {
    event.preventDefault();
    if (!form) return;
    setSaving(true);
    const { error } = await supabase
      .from('assistente_config')
      .update({ ...form, atualizado_em: new Date().toISOString() })
      .eq('id', 1);
    setSaving(false);
    if (error) { onError(error); return; }
    onSuccess('Limites do assistente atualizados.');
    setEditing(false);
    void load();
  }

  if (missing) {
    return <section className="panel adm-usage"><span className="eyebrow">ASSISTENTE VIRTUAL · IA</span><SetupNotice /></section>;
  }
  if (!usage) return null;

  const cfg = usage.config ?? { limite_por_minuto: 15, limite_por_dia: 500, limite_tokens_minuto: 250000, limite_usuario_minuto: 6 };
  const dayPct = Math.min(100, Math.round((usage.hoje.requisicoes / Math.max(1, cfg.limite_por_dia)) * 100));
  const minPct = Math.min(100, Math.round((usage.ultimo_minuto.requisicoes / Math.max(1, cfg.limite_por_minuto)) * 100));
  const level = (pct: number) => (pct >= 90 ? 'danger' : pct >= 70 ? 'warn' : 'ok');
  const maxDay = Math.max(1, ...usage.dias.map((d) => Number(d.requisicoes)));
  const resetAt = new Date(usage.reinicia_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  return (
    <section className="panel adm-usage">
      <div className="adm-usage-head">
        <div>
          <span className="eyebrow">ASSISTENTE VIRTUAL · IA (GEMINI)</span>
          <h3>Uso de hoje: {num(usage.hoje.requisicoes)} de {num(cfg.limite_por_dia)} requisições</h3>
        </div>
        <div className="adm-usage-actions">
          <button type="button" className="secondary-button" onClick={() => void load()}>Atualizar</button>
          <button type="button" className="secondary-button" onClick={() => setOpen((v) => !v)}>{open ? 'Ocultar detalhes' : 'Ver detalhes'}</button>
        </div>
      </div>

      <div className="adm-meters">
        <div className="adm-meter">
          <div className="adm-meter-label"><span>Limite diário</span><b>{dayPct}%</b></div>
          <div className="adm-bar"><i className={level(dayPct)} style={{ width: `${dayPct}%` }} /></div>
          <small>Zera às {resetAt} (meia-noite no horário do Google)</small>
        </div>
        <div className="adm-meter">
          <div className="adm-meter-label"><span>Último minuto</span><b>{num(usage.ultimo_minuto.requisicoes)} / {num(cfg.limite_por_minuto)}</b></div>
          <div className="adm-bar"><i className={level(minPct)} style={{ width: `${minPct}%` }} /></div>
          <small>Requisições por minuto (todas as pessoas juntas)</small>
        </div>
      </div>

      {open && (
        <div className="adm-usage-details">
          <div className="adm-chips">
            <span><b>{num(usage.hoje.conversas)}</b> perguntas hoje</span>
            <span><b>{num(usage.hoje.usuarios)}</b> pessoas</span>
            <span><b>{num(usage.hoje.audios)}</b> áudios</span>
            <span className={usage.hoje.erros ? 'bad' : ''}><b>{num(usage.hoje.erros)}</b> erros</span>
            <span><b>{num(usage.hoje.tokens_entrada + usage.hoje.tokens_saida)}</b> tokens hoje</span>
            <span><b>{num(usage.mes.requisicoes)}</b> requisições no mês</span>
            {usage.modelo_atual && <span>Modelo: <b>{usage.modelo_atual}</b></span>}
          </div>

          {usage.dias.length > 0 && (
            <div className="adm-days" aria-label="Requisições nos últimos 7 dias">
              {usage.dias.map((d) => (
                <div key={d.dia} className="adm-day" title={`${d.requisicoes} requisições, ${d.erros} erros`}>
                  <i style={{ height: `${Math.max(4, (Number(d.requisicoes) / maxDay) * 100)}%` }} />
                  <small>{d.dia.slice(8, 10)}/{d.dia.slice(5, 7)}</small>
                </div>
              ))}
            </div>
          )}

          {usage.ultimos_erros.length > 0 && (
            <div className="adm-errors">
              <b>Últimos erros</b>
              {usage.ultimos_erros.map((e, i) => (
                <span key={i}>{fmtDateTime(e.criado_em)} · {e.modelo ?? '—'} · {e.erro ?? `HTTP ${e.http_status}`}</span>
              ))}
            </div>
          )}

          {editing && form ? (
            <form className="adm-limits" onSubmit={saveLimits}>
              <label className="form-field">Requisições por dia
                <input type="number" min={1} value={form.limite_por_dia} onChange={(e) => setForm({ ...form, limite_por_dia: Number(e.target.value) })} />
              </label>
              <label className="form-field">Requisições por minuto
                <input type="number" min={1} value={form.limite_por_minuto} onChange={(e) => setForm({ ...form, limite_por_minuto: Number(e.target.value) })} />
              </label>
              <label className="form-field">Por pessoa, por minuto
                <input type="number" min={1} value={form.limite_usuario_minuto} onChange={(e) => setForm({ ...form, limite_usuario_minuto: Number(e.target.value) })} />
              </label>
              <div className="adm-limits-actions">
                <button type="button" className="secondary-button" onClick={() => setEditing(false)}>Cancelar</button>
                <button type="submit" className="primary-button" disabled={saving}>{saving ? 'Salvando…' : 'Salvar limites'}</button>
              </div>
            </form>
          ) : (
            <div className="adm-usage-foot">
              <span>
                Os limites seguem o plano gratuito do Google. Confira os valores do seu projeto em{' '}
                <a href="https://aistudio.google.com/usage" target="_blank" rel="noreferrer">Google AI Studio › Uso</a>.
                Ao chegar no limite diário, o app avisa e oferece o atendente.
              </span>
              <button type="button" className="secondary-button" onClick={() => { setForm(cfg); setEditing(true); }}>Editar limites</button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------
// Notificações gerais (avisos para todos / clientes / profissionais)
// ---------------------------------------------------------------------

type Audience = 'todos' | 'clientes' | 'profissionais';
const audienceLabel: Record<Audience, string> = {
  todos: 'Todos os usuários',
  clientes: 'Clientes',
  profissionais: 'Profissionais',
};

interface BroadcastRow {
  id_aviso: number; titulo: string; mensagem: string; publico: Audience; total: number;
  enviado_por_email: string | null; criado_em: string;
  enviados: number; sem_dispositivo: number; falhas: number; pendentes: number; abertas: number;
}

export function BroadcastPanel({ supabase, onSuccess, onError }: {
  supabase: SupabaseClient; onSuccess: Notify; onError: NotifyError;
}) {
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [audience, setAudience] = useState<Audience>('todos');
  const [recipients, setRecipients] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [history, setHistory] = useState<BroadcastRow[]>([]);
  const [missing, setMissing] = useState(false);
  const errorRef = useLatest(onError);

  const loadHistory = useCallback(async () => {
    const { data, error } = await supabase.rpc('admin_historico_avisos', { p_limite: 30 });
    if (error) {
      if (missingSetup(error)) setMissing(true); else errorRef.current(error);
      return;
    }
    setMissing(false);
    setHistory((data ?? []) as BroadcastRow[]);
  }, [supabase, errorRef]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  useEffect(() => {
    let active = true;
    setRecipients(null);
    void supabase.rpc('admin_contar_publico_aviso', { p_publico: audience }).then(({ data, error }) => {
      if (active && !error) setRecipients(Number(data ?? 0));
    });
    return () => { active = false; };
  }, [supabase, audience]);

  useEffect(() => { setConfirming(false); }, [title, message, audience]);

  const valid = title.trim().length > 0 && title.trim().length <= 140 && message.trim().length > 0 && message.trim().length <= 1000;

  async function send() {
    if (!valid) return;
    if (!confirming) { setConfirming(true); return; }
    setSending(true);
    const { data, error } = await supabase.rpc('admin_enviar_aviso_geral', {
      p_titulo: title.trim(), p_mensagem: message.trim(), p_publico: audience,
    });
    setSending(false);
    setConfirming(false);
    if (error) { onError(error); return; }
    const total = Number((data as { total?: number } | null)?.total ?? 0);
    onSuccess(`Aviso enviado para ${total} ${total === 1 ? 'pessoa' : 'pessoas'}.`);
    setTitle('');
    setMessage('');
    void loadHistory();
    window.setTimeout(() => void loadHistory(), 6000); // status de entrega
  }

  if (missing) {
    return (
      <section className="panel data-panel">
        <div className="panel-heading"><div><span className="eyebrow">COMUNICAÇÃO</span><h3>Notificações gerais</h3></div></div>
        <SetupNotice />
      </section>
    );
  }

  return (
    <div className="adm-stack">
      <section className="panel data-panel">
        <div className="panel-heading"><div><span className="eyebrow">COMUNICAÇÃO</span><h3>Enviar aviso geral</h3></div></div>
        <div className="adm-broadcast">
          <div className="adm-broadcast-form">
            <div className="form-grid">
              <label className="form-field">Título
                <input maxLength={140} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Ex.: Manutenção programada" />
              </label>
              <label className="form-field">Destinatários
                <select value={audience} onChange={(e) => setAudience(e.target.value as Audience)}>
                  {(Object.keys(audienceLabel) as Audience[]).map((a) => <option key={a} value={a}>{audienceLabel[a]}</option>)}
                </select>
              </label>
            </div>
            <label className="form-field">Mensagem
              <textarea rows={5} maxLength={1000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Digite o conteúdo do aviso..." />
            </label>
            <div className="adm-broadcast-actions">
              <span>
                {recipients === null ? 'Contando destinatários…' : `${recipients} ${recipients === 1 ? 'pessoa vai' : 'pessoas vão'} receber no app e por notificação push.`}
                <small>{message.trim().length}/1000</small>
              </span>
              {confirming && <button type="button" className="secondary-button" onClick={() => setConfirming(false)}>Cancelar</button>}
              <button type="button" className={confirming ? 'danger-button solid' : 'primary-button'} disabled={!valid || sending || recipients === 0} onClick={() => void send()}>
                {sending ? 'Enviando…' : confirming ? `Confirmar envio para ${recipients ?? 0}` : 'Enviar aviso'}
              </button>
            </div>
          </div>
          <div className="adm-phone" aria-label="Pré-visualização da notificação">
            <span className="adm-phone-label">Pré-visualização</span>
            <div className="adm-push">
              <div className="adm-push-app"><i />ConsertaJá · agora</div>
              <b>{title.trim() || 'Título do aviso'}</b>
              <p>{message.trim() || 'A mensagem do aviso aparece aqui.'}</p>
            </div>
          </div>
        </div>
      </section>

      <section className="panel data-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">HISTÓRICO</span><h3>Avisos enviados</h3></div>
          <button type="button" className="secondary-button" onClick={() => void loadHistory()}>Atualizar</button>
        </div>
        {history.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Aviso</th><th>Público</th><th>Destinatários</th><th>Entregues</th><th>Sem celular</th><th>Falhas</th><th>Abertos</th><th>Data</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id_aviso}>
                    <td><b>{h.titulo}</b><small>{h.mensagem.length > 80 ? `${h.mensagem.slice(0, 80)}…` : h.mensagem}</small></td>
                    <td>{audienceLabel[h.publico] ?? h.publico}</td>
                    <td>{h.total}</td>
                    <td>{h.enviados}{h.pendentes > 0 && <small>{h.pendentes} enviando</small>}</td>
                    <td>{h.sem_dispositivo}</td>
                    <td className={h.falhas ? 'error-cell' : ''}>{h.falhas}</td>
                    <td>{h.abertas}</td>
                    <td>{fmtDateTime(h.criado_em)}<small>{h.enviado_por_email ?? ''}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <div className="adm-empty">Nenhum aviso enviado ainda.</div>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------
// Falhas de notificação (push)
// ---------------------------------------------------------------------

interface PushRow {
  id_notificacao: number; fk_usuario: number; tipo: string | null; titulo: string;
  push_status: string; push_erro: string | null; push_tentativas: number; data_criacao: string;
}
interface PushSummary {
  total: number; enviado: number; falhou: number; sem_dispositivo: number;
  travado: number; pendente: number; nao_enviar: number;
}
type PushTab = 'falhas' | 'travadas' | 'sem_dispositivo' | 'todas';

const statusText: Record<string, string> = {
  falhou: 'Falhou',
  enviando: 'Travada',
  pendente: 'Não enviada',
  sem_dispositivo: 'Sem celular',
};

function classify(row: PushRow): PushTab | null {
  const age = Date.now() - new Date(row.data_criacao).getTime();
  if (row.push_status === 'falhou') return 'falhas';
  if (row.push_status === 'enviando' && age > 5 * 60_000) return 'travadas';
  if (row.push_status === 'pendente' && (row.push_erro || age > 2 * 60_000)) return 'travadas';
  if (row.push_status === 'sem_dispositivo') return 'sem_dispositivo';
  return null;
}

function explain(row: PushRow) {
  if (row.push_erro) return row.push_erro;
  switch (classify(row)) {
    case 'travadas': return 'A função de envio não respondeu. Reenvie; se repetir, confira a Edge Function enviar-notificacao.';
    case 'sem_dispositivo': return 'A pessoa não tem celular registrado (não abriu o app logado ou recusou notificações).';
    default: return 'Sem detalhes.';
  }
}

export function PushFailuresPanel({ supabase, userName, search, onSuccess, onError }: {
  supabase: SupabaseClient; userName: (id: number) => string | undefined; search: string;
  onSuccess: Notify; onError: NotifyError;
}) {
  const [rows, setRows] = useState<PushRow[]>([]);
  const [summary, setSummary] = useState<PushSummary | null>(null);
  const [tab, setTab] = useState<PushTab>('falhas');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [resending, setResending] = useState(false);
  const [missing, setMissing] = useState(false);
  const errorRef = useLatest(onError);

  const load = useCallback(async () => {
    setLoading(true);
    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    const [list, sum] = await Promise.all([
      supabase
        .from('notificacoes')
        .select('id_notificacao,fk_usuario,tipo,titulo,push_status,push_erro,push_tentativas,data_criacao')
        .in('push_status', ['falhou', 'enviando', 'pendente', 'sem_dispositivo'])
        .gte('data_criacao', since)
        .order('data_criacao', { ascending: false })
        .limit(500),
      supabase.rpc('admin_resumo_push', { p_dias: 7 }),
    ]);
    setLoading(false);
    if (list.error) { errorRef.current(list.error); return; }
    setRows((list.data ?? []) as PushRow[]);
    if (sum.error) { if (missingSetup(sum.error)) setMissing(true); }
    else { setMissing(false); setSummary(sum.data as PushSummary); }
    setSelected(new Set());
  }, [supabase, errorRef]);

  useEffect(() => { void load(); }, [load]);

  const classified = useMemo(() => rows
    .map((row) => ({ row, kind: classify(row) }))
    .filter((r): r is { row: PushRow; kind: PushTab } => r.kind !== null), [rows]);

  const counts = useMemo(() => {
    const c = { falhas: 0, travadas: 0, sem_dispositivo: 0, todas: classified.length };
    classified.forEach(({ kind }) => { c[kind as Exclude<PushTab, 'todas'>] += 1; });
    return c;
  }, [classified]);

  const term = search.trim().toLocaleLowerCase('pt-BR');
  const visible = classified.filter(({ row, kind }) =>
    (tab === 'todas' || kind === tab)
    && (!term || `${row.titulo} ${row.push_erro ?? ''} ${userName(row.fk_usuario) ?? ''}`.toLocaleLowerCase('pt-BR').includes(term)));

  async function resend(ids: number[]) {
    if (!ids.length) return;
    setResending(true);
    const { data, error } = await supabase.rpc('admin_reenviar_push', { p_ids: ids });
    setResending(false);
    if (error) {
      if (missingSetup(error)) setMissing(true); else onError(error);
      return;
    }
    onSuccess(`${Number(data ?? 0)} notificação(ões) reenviada(s). O resultado aparece em alguns segundos.`);
    window.setTimeout(() => void load(), 4000);
  }

  function toggle(id: number) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const successRate = summary && summary.total - summary.nao_enviar > 0
    ? Math.round((summary.enviado / (summary.total - summary.nao_enviar)) * 100)
    : null;
  const tabs: { key: PushTab; label: string }[] = [
    { key: 'falhas', label: 'Falhas' },
    { key: 'travadas', label: 'Travadas' },
    { key: 'sem_dispositivo', label: 'Sem celular' },
    { key: 'todas', label: 'Todas' },
  ];

  return (
    <div className="adm-stack">
      {missing && <section className="panel"><SetupNotice /></section>}
      {summary && (
        <div className="adm-kpis">
          <div className="metric-card"><span className="metric-label">Enviadas (7 dias)</span><b className="metric-value">{num(summary.enviado)}</b><span className="metric-note">{successRate === null ? 'sem envios' : `${successRate}% de sucesso`}</span></div>
          <div className="metric-card"><span className="metric-label">Falhas</span><b className="metric-value">{num(summary.falhou)}</b><span className="metric-note">erro ao entregar no celular</span></div>
          <div className="metric-card"><span className="metric-label">Travadas</span><b className="metric-value">{num(summary.travado)}</b><span className="metric-note">sem resposta da função de envio</span></div>
          <div className="metric-card"><span className="metric-label">Sem celular</span><b className="metric-value">{num(summary.sem_dispositivo)}</b><span className="metric-note">pessoa sem dispositivo registrado</span></div>
        </div>
      )}

      <section className="panel data-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">DISPOSITIVOS · ÚLTIMOS 30 DIAS</span><h3>Falhas de notificação</h3></div>
          <div className="adm-usage-actions">
            {selected.size > 0 && (
              <button type="button" className="primary-button" disabled={resending} onClick={() => void resend([...selected])}>
                {resending ? 'Reenviando…' : `Reenviar ${selected.size} selecionada(s)`}
              </button>
            )}
            <button type="button" className="secondary-button" onClick={() => void load()}>Atualizar</button>
          </div>
        </div>

        <div className="adm-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? 'active' : ''} onClick={() => { setTab(t.key); setSelected(new Set()); }}>
              {t.label} <small>{counts[t.key]}</small>
            </button>
          ))}
        </div>

        {loading ? <div className="adm-empty">Carregando…</div> : visible.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 32 }}>
                    <input
                      type="checkbox"
                      aria-label="Selecionar todas"
                      checked={visible.length > 0 && visible.every(({ row }) => selected.has(row.id_notificacao))}
                      onChange={(e) => setSelected(e.target.checked ? new Set(visible.map(({ row }) => row.id_notificacao)) : new Set())}
                    />
                  </th>
                  <th>Notificação</th><th>Usuário</th><th>Situação</th><th>Motivo</th><th>Tentativas</th><th>Data</th><th />
                </tr>
              </thead>
              <tbody>
                {visible.map(({ row, kind }) => (
                  <tr key={row.id_notificacao}>
                    <td><input type="checkbox" aria-label={`Selecionar #${row.id_notificacao}`} checked={selected.has(row.id_notificacao)} onChange={() => toggle(row.id_notificacao)} /></td>
                    <td><b>{row.titulo}</b><small>#{row.id_notificacao} · {row.tipo ?? '—'}</small></td>
                    <td>{userName(row.fk_usuario) ?? `#${row.fk_usuario}`}</td>
                    <td><span className={`adm-pill ${kind}`}>{statusText[row.push_status] ?? row.push_status}</span></td>
                    <td className={kind === 'sem_dispositivo' ? '' : 'error-cell'}>{explain(row)}</td>
                    <td>{row.push_tentativas}</td>
                    <td>{fmtDateTime(row.data_criacao)}</td>
                    <td><button type="button" className="secondary-button" disabled={resending} onClick={() => void resend([row.id_notificacao])}>Reenviar</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="adm-empty">
            {tab === 'falhas' ? 'Nenhuma falha nos últimos 30 dias.' : 'Nada por aqui.'}
          </div>
        )}
        <div className="table-footer">{visible.length} notificações exibidas</div>
      </section>
    </div>
  );
}
