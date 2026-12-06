import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';

// =====================================================================
// Suporte · atendimentos abertos pelo app (Fale Conosco / assistente)
// Tabelas: suporte_atendimentos e suporte_mensagens
// (criadas por supabase/suporte_atendimento.sql)
// =====================================================================

type SupportStatus = 'aguardando' | 'em_atendimento' | 'encerrado';
type StatusFilter = SupportStatus | 'todos';

interface SupportTicket {
  id_atendimento: number;
  fk_usuario: number | null;
  nome_usuario: string | null;
  perfil: string | null;
  assunto: string;
  categoria: string | null;
  status: SupportStatus;
  admin_id: string | null;
  admin_nome: string | null;
  ultima_mensagem: string | null;
  ultima_mensagem_em: string | null;
  nao_lidas_admin: number;
  criado_em: string;
  atualizado_em: string;
  encerrado_em: string | null;
}

interface SupportMessage {
  id_mensagem: number;
  fk_atendimento: number;
  autor: 'usuario' | 'admin' | 'bot' | 'sistema';
  autor_nome: string | null;
  conteudo: string;
  historico: boolean;
  criado_em: string;
}

const statusLabel: Record<SupportStatus, string> = {
  aguardando: 'Aguardando',
  em_atendimento: 'Em atendimento',
  encerrado: 'Encerrado',
};

const quickReplies = [
  'Olá! Sou da equipe ConsertaJá e vou te ajudar. Pode me contar o que aconteceu?',
  'Pode me informar o número do pedido, por favor?',
  'Obrigado pelas informações! Vou verificar e já te retorno por aqui.',
  'Lembrando: nunca compartilhe sua senha, código de verificação ou dados do cartão.',
  'Consegui te ajudar? Se estiver tudo certo, vou encerrar este atendimento.',
];

const protocol = (id: number) => `#${String(id).padStart(6, '0')}`;

function timeAgo(value: string | null) {
  if (!value) return '';
  const diff = Date.now() - new Date(value).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  return new Date(value).toLocaleDateString('pt-BR');
}

function clock(value: string) {
  return new Date(value).toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
  });
}

function isMissingTable(error: { code?: string; message?: string } | null) {
  return !!error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message ?? ''));
}

/** Quantos atendimentos precisam de atenção (aguardando ou com não lidas). */
export function useSupportPending(supabase: SupabaseClient | null) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    const load = async () => {
      const { data, error } = await supabase
        .from('suporte_atendimentos')
        .select('id_atendimento, status, nao_lidas_admin')
        .neq('status', 'encerrado');
      if (!active || error) return;
      setCount((data ?? []).filter((t) => t.status === 'aguardando' || (t.nao_lidas_admin ?? 0) > 0).length);
    };
    void load();
    const channel = supabase
      .channel('suporte-pendentes')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'suporte_atendimentos' }, () => void load())
      .subscribe();
    return () => {
      active = false;
      void supabase.removeChannel(channel);
    };
  }, [supabase]);
  return count;
}

export function SupportPanel({
  supabase,
  adminEmail,
  search,
  onSuccess,
  onError,
}: {
  supabase: SupabaseClient | null;
  adminEmail: string;
  search: string;
  onSuccess: (text: string) => void;
  onError: (error: unknown) => void;
}) {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>('aguardando');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [agentName, setAgentName] = useState(() => {
    try {
      const saved = localStorage.getItem('suporte_nome_atendente');
      if (saved) return saved;
    } catch { /* sem storage */ }
    const base = adminEmail.split('@')[0] ?? 'Equipe';
    return base.charAt(0).toUpperCase() + base.slice(1);
  });
  // Callbacks do painel mudam a cada render: guardados em ref para não
  // recriar a assinatura de tempo real.
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const reportError = useCallback((error: unknown) => onErrorRef.current(error), []);
  const endRef = useRef<HTMLDivElement | null>(null);
  const selectedRef = useRef<number | null>(null);
  selectedRef.current = selectedId;

  const loadTickets = useCallback(async () => {
    if (!supabase) return;
    const { data, error } = await supabase
      .from('suporte_atendimentos')
      .select('*')
      .order('atualizado_em', { ascending: false })
      .limit(300);
    setLoading(false);
    if (error) {
      if (isMissingTable(error)) setMissing(true);
      else reportError(error);
      return;
    }
    setMissing(false);
    setTickets((data ?? []) as SupportTicket[]);
  }, [supabase, reportError]);

  const markRead = useCallback(async (id: number) => {
    if (!supabase) return;
    await supabase.rpc('suporte_marcar_lido', { p_id: id });
  }, [supabase]);

  const loadMessages = useCallback(async (id: number) => {
    if (!supabase) return;
    setLoadingMessages(true);
    const { data, error } = await supabase
      .from('suporte_mensagens')
      .select('*')
      .eq('fk_atendimento', id)
      .order('criado_em', { ascending: true })
      .order('id_mensagem', { ascending: true });
    setLoadingMessages(false);
    if (error) {
      reportError(error);
      return;
    }
    setMessages((data ?? []) as SupportMessage[]);
    void markRead(id);
  }, [supabase, reportError, markRead]);

  useEffect(() => {
    void loadTickets();
    if (!supabase) return undefined;
    const channel = supabase
      .channel('suporte-painel')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'suporte_atendimentos' }, () => void loadTickets())
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'suporte_mensagens' }, (payload) => {
        const msg = payload.new as SupportMessage;
        if (msg.fk_atendimento === selectedRef.current) {
          setMessages((current) => (current.some((m) => m.id_mensagem === msg.id_mensagem) ? current : [...current, msg]));
          if (msg.autor === 'usuario') void markRead(msg.fk_atendimento);
        }
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [supabase, loadTickets, markRead]);

  useEffect(() => {
    if (selectedId != null) {
      setShowHistory(false);
      void loadMessages(selectedId);
    } else {
      setMessages([]);
    }
  }, [selectedId, loadMessages]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, selectedId]);

  const counts = useMemo(() => ({
    aguardando: tickets.filter((t) => t.status === 'aguardando').length,
    em_atendimento: tickets.filter((t) => t.status === 'em_atendimento').length,
    encerrado: tickets.filter((t) => t.status === 'encerrado').length,
    todos: tickets.length,
  }), [tickets]);

  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return tickets.filter((t) => {
      if (filter !== 'todos' && t.status !== filter) return false;
      if (!term) return true;
      return [t.nome_usuario, t.assunto, t.ultima_mensagem, protocol(t.id_atendimento)]
        .some((v) => (v ?? '').toLowerCase().includes(term));
    });
  }, [tickets, filter, search]);

  const selected = tickets.find((t) => t.id_atendimento === selectedId) ?? null;
  const history = messages.filter((m) => m.historico);
  const conversation = messages.filter((m) => !m.historico);

  function saveAgentName(value: string) {
    setAgentName(value);
    try { localStorage.setItem('suporte_nome_atendente', value); } catch { /* ignore */ }
  }

  async function updateTicket(patch: Partial<SupportTicket>, okText: string) {
    if (!supabase || !selected) return;
    const { error } = await supabase
      .from('suporte_atendimentos')
      .update({ ...patch, atualizado_em: new Date().toISOString() })
      .eq('id_atendimento', selected.id_atendimento);
    if (error) onError(error);
    else {
      onSuccess(okText);
      void loadTickets();
    }
  }

  async function sendSystem(text: string) {
    if (!supabase || !selected) return;
    // Mensagem de sistema só pode ser criada pelas funções do banco; o
    // admin registra como mensagem própria.
    await supabase.from('suporte_mensagens').insert({
      fk_atendimento: selected.id_atendimento, autor: 'admin', autor_nome: agentName.trim() || 'Equipe', conteudo: text,
    });
  }

  async function assume() {
    if (!supabase || !selected) return;
    const { data } = await supabase.auth.getUser();
    await updateTicket({ status: 'em_atendimento', admin_id: data.user?.id ?? null, admin_nome: agentName.trim() || 'Equipe' }, 'Atendimento assumido.');
  }

  async function close() {
    if (!supabase || !selected) return;
    const { error } = await supabase.rpc('suporte_encerrar_atendimento', { p_id: selected.id_atendimento });
    if (error) onError(error);
    else {
      onSuccess('Atendimento encerrado.');
      void loadTickets();
      void loadMessages(selected.id_atendimento);
    }
  }

  async function reopen() {
    await updateTicket({ status: 'em_atendimento', encerrado_em: null }, 'Atendimento reaberto.');
    await sendSystem('Reabrimos este atendimento para continuar a conversa.');
  }

  async function send(text?: string) {
    const content = (text ?? draft).trim();
    if (!supabase || !selected || !content || sending) return;
    setSending(true);
    const { error } = await supabase.from('suporte_mensagens').insert({
      fk_atendimento: selected.id_atendimento,
      autor: 'admin',
      autor_nome: agentName.trim() || 'Equipe',
      conteudo: content,
    });
    setSending(false);
    if (error) {
      onError(error);
      return;
    }
    if (!text) setDraft('');
    void loadTickets();
  }

  if (!supabase) {
    return <section className="panel unavailable-panel"><h2>Supabase não configurado</h2></section>;
  }

  if (missing) {
    return (
      <section className="panel unavailable-panel">
        <span className="eyebrow">CONFIGURAÇÃO PENDENTE</span>
        <h2>Tabelas de suporte não encontradas</h2>
        <p>Rode o arquivo <b>supabase/suporte_atendimento.sql</b> no SQL Editor do Supabase. Ele cria as tabelas de atendimento, as permissões e o tempo real.</p>
      </section>
    );
  }

  return (
    <section className="support-layout">
      <aside className="panel support-list">
        <div className="support-list-head">
          <div><span className="eyebrow">ATENDIMENTO</span><h3>Chamados</h3></div>
          <button className="secondary-button" type="button" onClick={() => void loadTickets()}>Atualizar</button>
        </div>
        <div className="support-tabs" role="tablist">
          {(['aguardando', 'em_atendimento', 'encerrado', 'todos'] as StatusFilter[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={`support-tab ${filter === key ? 'active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {key === 'todos' ? 'Todos' : statusLabel[key]}
              <small>{counts[key]}</small>
            </button>
          ))}
        </div>
        <div className="support-items">
          {loading && <div className="support-empty">Carregando…</div>}
          {!loading && visible.length === 0 && (
            <div className="support-empty">
              <b>Nenhum chamado aqui</b>
              <span>Quando alguém pedir para falar com um atendente no app, o chamado aparece nesta lista.</span>
            </div>
          )}
          {visible.map((t) => (
            <button
              key={t.id_atendimento}
              type="button"
              className={`support-item ${selectedId === t.id_atendimento ? 'active' : ''}`}
              onClick={() => setSelectedId(t.id_atendimento)}
            >
              <span className={`support-avatar ${t.status}`}>{(t.nome_usuario ?? '?').charAt(0).toUpperCase()}</span>
              <span className="support-item-body">
                <span className="support-item-top">
                  <b>{t.nome_usuario ?? 'Usuário'}</b>
                  <small>{timeAgo(t.ultima_mensagem_em ?? t.criado_em)}</small>
                </span>
                <span className="support-item-subject">{protocol(t.id_atendimento)} · {t.assunto}</span>
                <span className="support-item-last">{t.ultima_mensagem ?? 'Sem mensagens'}</span>
              </span>
              {t.nao_lidas_admin > 0 && <span className="support-unread">{t.nao_lidas_admin}</span>}
            </button>
          ))}
        </div>
      </aside>

      <div className="panel support-chat">
        {!selected ? (
          <div className="support-placeholder">
            <span className="unavailable-icon">💬</span>
            <h3>Selecione um chamado</h3>
            <p>As mensagens chegam em tempo real. Responda por aqui e o usuário recebe uma notificação no celular.</p>
          </div>
        ) : (
          <>
            <header className="support-chat-head">
              <div>
                <span className="eyebrow">PROTOCOLO {protocol(selected.id_atendimento)}</span>
                <h3>{selected.nome_usuario ?? 'Usuário'} <span className="support-profile">{selected.perfil ?? 'usuário'}</span></h3>
                <p>{selected.assunto} · aberto em {clock(selected.criado_em)}{selected.admin_nome ? ` · atendente: ${selected.admin_nome}` : ''}</p>
              </div>
              <div className="support-chat-actions">
                <span className={`support-status ${selected.status}`}>{statusLabel[selected.status]}</span>
                {selected.status === 'aguardando' && <button className="primary-button" type="button" onClick={() => void assume()}>Assumir</button>}
                {selected.status !== 'encerrado'
                  ? <button className="secondary-button" type="button" onClick={() => void close()}>Encerrar</button>
                  : <button className="secondary-button" type="button" onClick={() => void reopen()}>Reabrir</button>}
              </div>
            </header>

            <div className="support-messages">
              {loadingMessages && <div className="support-empty">Carregando conversa…</div>}
              {history.length > 0 && (
                <div className="support-history">
                  <button type="button" onClick={() => setShowHistory((v) => !v)}>
                    {showHistory ? '▾' : '▸'} Conversa com o assistente virtual ({history.length} mensagens)
                  </button>
                  {showHistory && history.map((m) => (
                    <p key={m.id_mensagem}><b>{m.autor === 'usuario' ? (m.autor_nome || 'Usuário') : 'Assistente'}:</b> {m.conteudo}</p>
                  ))}
                </div>
              )}
              {conversation.map((m) => (
                m.autor === 'sistema'
                  ? <div key={m.id_mensagem} className="support-system">{m.conteudo}</div>
                  : (
                    <div key={m.id_mensagem} className={`support-bubble ${m.autor === 'admin' ? 'mine' : ''}`}>
                      <small>{m.autor === 'admin' ? (m.autor_nome || 'Equipe') : (m.autor_nome || selected.nome_usuario || 'Usuário')} · {clock(m.criado_em)}</small>
                      <span>{m.conteudo}</span>
                    </div>
                  )
              ))}
              <div ref={endRef} />
            </div>

            {selected.status !== 'encerrado' ? (
              <footer className="support-composer">
                <div className="support-quick">
                  {quickReplies.map((q) => (
                    <button key={q} type="button" onClick={() => setDraft(q)} title={q}>{q.length > 38 ? `${q.slice(0, 38)}…` : q}</button>
                  ))}
                </div>
                <div className="support-compose-row">
                  <label className="support-agent">
                    Assinar como
                    <input value={agentName} onChange={(e) => saveAgentName(e.target.value)} maxLength={40} />
                  </label>
                  <textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    rows={2}
                    maxLength={4000}
                    placeholder="Escreva a resposta… (Enter envia, Shift+Enter quebra linha)"
                  />
                  <button className="primary-button" type="button" disabled={sending || !draft.trim()} onClick={() => void send()}>
                    {sending ? 'Enviando…' : 'Enviar'}
                  </button>
                </div>
              </footer>
            ) : (
              <footer className="support-closed">Atendimento encerrado{selected.encerrado_em ? ` em ${clock(selected.encerrado_em)}` : ''}. Reabra para responder.</footer>
            )}
          </>
        )}
      </div>
    </section>
  );
}
