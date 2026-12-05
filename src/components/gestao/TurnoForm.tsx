'use client';

import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { calcularTurno, criarTurno, decimal, moeda, novoFormulario, numero, type DadosPersistidos, type Lancamento, type TurnoFormulario } from '@/lib/gestao';
import { Campo, Valor } from './Campo';
import { sinalSaldo } from './saldo';

type Acao = { tipo: 'campo'; campo: Exclude<keyof TurnoFormulario, 'reservas'>; valor: string }
  | { tipo: 'adicionar'; id: string } | { tipo: 'reserva'; id: string; campo: 'nome' | 'valor'; valor: string; nomeCatalogo?: string }
  | { tipo: 'remover'; id: string };
function reduzir(form: TurnoFormulario, acao: Acao): TurnoFormulario {
  switch (acao.tipo) {
    case 'campo': return { ...form, [acao.campo]: acao.valor };
    case 'adicionar': return { ...form, reservas: [...form.reservas, { id: acao.id, nome: '', valor: '' }] };
    case 'reserva': {
      const reservas = form.reservas.some(r => r.id === acao.id) || acao.nomeCatalogo === undefined
        ? form.reservas : [...form.reservas, { id: acao.id, nome: acao.nomeCatalogo, valor: '' }];
      return { ...form, reservas: reservas.map(r => r.id === acao.id ? { ...r, [acao.campo]: acao.valor } : r) };
    }
    case 'remover': return { ...form, reservas: form.reservas.filter(r => r.id !== acao.id) };
  }
}

export default function TurnoForm({ dados, original, onSalvar, onCancelar, onComando, onDiagnostico, bloquearEnvio, bloqueioDiagnostico }: {
  dados: DadosPersistidos; original?: Lancamento; onSalvar: (item: Lancamento, base: DadosPersistidos) => void; onCancelar: () => void;
  onComando?: (form: TurnoFormulario, base: DadosPersistidos, tentativa: string) => Promise<boolean>;
  onDiagnostico?: (tentativa: string, etapa: string, duracaoMs?: number) => Promise<void>;
  bloquearEnvio?: boolean; bloqueioDiagnostico?: string;
}) {
  const [rascunho, dispatch] = useReducer(reduzir, undefined, () => novoFormulario(dados.reservasDiarias, original));
  const [base] = useState(() => structuredClone(dados));
  const baseComando = useRef<DadosPersistidos>(null);
  const diagnosticoRef = useRef(onDiagnostico);
  const tentativaAtual = useRef<string | null>(null);
  const processamentoAtivo = useRef(false);
  const [erro, setErro] = useState('');
  const [processando, setProcessando] = useState(false);
  const form = rascunho;
  const idsDuplicados = useMemo(() => {
    const contagemPorId = new Map<string, number>();
    for (const reserva of form.reservas) contagemPorId.set(reserva.id, (contagemPorId.get(reserva.id) ?? 0) + 1);
    return new Set([...contagemPorId].filter(([, quantidade]) => quantidade > 1).map(([id]) => id));
  }, [form.reservas]);
  const diaJaRateado = useMemo(() => dados.historico.some(h => h.id !== original?.id && !h.estornadoPor && h.tipo === 'turno'
    && h.data === form.data.split('-').reverse().join('/')
    && (h.custosFixosDia > 0 || Object.values(h.detalheCustosFixosDia ?? {}).some(v => v !== 0))),
  [dados.historico, form.data, original?.id]);
  const conta = calcularTurno(form, dados.custosFixos, original, dados.historico, diaJaRateado);
  useEffect(() => { diagnosticoRef.current = onDiagnostico; }, [onDiagnostico]);
  useEffect(() => {
    if (bloqueioDiagnostico) void diagnosticoRef.current?.(crypto.randomUUID(), bloqueioDiagnostico).catch(() => {});
  }, [bloqueioDiagnostico]);
  useEffect(() => {
    if (idsDuplicados.size) void diagnosticoRef.current?.(crypto.randomUUID(), 'blocked-duplicate-identifiers').catch(() => {});
  }, [idsDuplicados.size]);
  const campo = (nome: Exclude<keyof TurnoFormulario, 'reservas'>, valor: string) => dispatch({ tipo: 'campo', campo: nome, valor });
  const registrarEtapa = (etapa: string, duracaoMs?: number) => {
    if (!onDiagnostico) return;
    const tentativa = tentativaAtual.current ??= crypto.randomUUID();
    void onDiagnostico(tentativa, etapa, duracaoMs).catch(() => {});
  };
  const salvar = async (event: React.FormEvent) => {
    event.preventDefault();
    const inicioValidacaoLocal = performance.now();
    if (processamentoAtivo.current || processando) { registrarEtapa('blocked'); return; }
    tentativaAtual.current ??= crypto.randomUUID();
    registrarEtapa('submit');
    if (bloquearEnvio) { registrarEtapa('blocked'); tentativaAtual.current = null; return; }
    setErro('');
    if (idsDuplicados.size) { registrarEtapa('duplicate-reservation'); tentativaAtual.current = null; setErro('Há reservas com identificadores repetidos no cadastro. Revise essas reservas antes de salvar para preservar os vínculos existentes.'); return; }
    if (form.reservas.some(r => !r.nome.trim())) { registrarEtapa('empty-reservation-name'); tentativaAtual.current = null; setErro('Dê um nome a cada reserva ou remova as que não deseja salvar.'); return; }
    if (numero(form.kmTotal) < numero(form.kmTrabalhado)) { registrarEtapa('invalid-kilometers'); tentativaAtual.current = null; setErro('O KM total deve ser maior ou igual ao KM trabalhado.'); return; }
    if (!numero(form.faturamento) && !numero(form.combustivel) && !conta.totalReservas && !conta.acidente && !conta.reserva1 && !conta.reserva2) {
      registrarEtapa('empty-turn');
      tentativaAtual.current = null;
      setErro('Preencha o faturamento, o combustível ou uma reserva para salvar.'); return;
    }
    if (!original && dados.historico.some(h => h.tipo === 'turno' && h.data === form.data.split('-').reverse().join('/')) && !window.confirm('Já existe um turno nessa data. Deseja adicionar outro?')) { registrarEtapa('duplicate-date-canceled'); tentativaAtual.current = null; return; }
    if (onComando) {
      processamentoAtivo.current = true;
      setProcessando(true);
      registrarEtapa('request-start', Math.round(performance.now() - inicioValidacaoLocal));
      try {
        const confirmado = await onComando(form, original ? base : baseComando.current ?? dados, tentativaAtual.current!);
        if (!confirmado) registrarEtapa('operation-unconfirmed');
      } finally { processamentoAtivo.current = false; tentativaAtual.current = null; setProcessando(false); }
    }
    else onSalvar(criarTurno(form, dados.custosFixos, original?.id ?? crypto.randomUUID(), original, dados.historico), base);
  };
  return <form onSubmit={salvar} onInvalidCapture={() => { registrarEtapa('native-validation-blocked'); tentativaAtual.current = null; }} onChangeCapture={() => { if (onComando) baseComando.current ??= dados; }} className="turno-grid">
    <div className="pilha">
      <section className="painel">
        <div className="titulo-linha"><div><p className="sobretitulo">SEU TRABALHO</p><h2>{original ? 'Editar turno' : 'Registrar turno'}</h2></div><span className="selo">{original ? 'Edição' : 'Novo'}</span></div>
        <div className="duas-colunas"><Campo label="Data do turno" type="date" required value={form.data} onChange={e => campo('data', e.currentTarget.value)} /><Valor label="Faturamento bruto (R$)" value={form.faturamento} onChange={v => campo('faturamento', v)} /></div>
      </section>
      <section className="painel">
        <h2>Abastecimento e quilometragem</h2><p className="ajuda">Informe os valores do turno. Os indicadores são atualizados na hora.</p>
        <div className="duas-colunas">
          <Valor label="Valor gasto (R$)" value={form.combustivel} onChange={v => campo('combustivel', v)} />
          <Valor label="Litros" value={form.litros} onChange={v => campo('litros', v)} />
          <Valor label="KM trabalhado" value={form.kmTrabalhado} onChange={v => campo('kmTrabalhado', v)} />
          <Valor label="KM total do carro" value={form.kmTotal} onChange={v => campo('kmTotal', v)} />
        </div>
        <div className="indicadores" aria-live="polite">
          <div><span>Preço por litro</span><strong data-testid="preco-litro">{conta.litros > 0 ? `${moeda(conta.precoLitro)}/L` : '—'}</strong><small>{moeda(conta.combustivel)} ÷ {decimal(conta.litros)} L</small></div>
          <div><span>Consumo médio</span><strong data-testid="consumo">{conta.litros > 0 ? `${decimal(conta.consumo)} km/L` : '—'}</strong><small>{decimal(conta.km)} km ÷ {decimal(conta.litros)} L</small></div>
        </div>
      </section>
      <section className="painel">
        <div className="titulo-linha"><div><h2>Reservas do turno</h2><p className="ajuda">Você pode ajustar os nomes e valores deste turno. Remover uma linha não desativa a caixinha.</p></div>{!original && <button type="button" className="botao secundario" onClick={() => dispatch({ tipo: 'adicionar', id: crypto.randomUUID() })}>+ Adicionar reserva</button>}</div>
        {idsDuplicados.size > 0 && <p role="alert" className="mensagem aviso">Há reservas repetidas no cadastro: {[...new Set(form.reservas.filter(r => idsDuplicados.has(r.id)).map(r => r.nome || 'Reserva sem nome'))].join(', ')}. Os dados foram preservados; revise esses identificadores antes de salvar.</p>}
        {form.reservas.length === 0 && <p className="vazio">Nenhuma reserva neste turno.</p>}
        <div className="pilha compacta">{form.reservas.map((r, indice) => <div className="linha-reserva" key={`${r.id}-${indice}`} data-testid="reserva">
          <Campo label="Nome da reserva" value={r.nome} readOnly={Boolean((onComando && original) || idsDuplicados.has(r.id))} placeholder="Ex.: Manutenção, férias…" onChange={e => dispatch({ tipo: 'reserva', id: r.id, campo: 'nome', valor: e.currentTarget.value })} />
          <Valor label="Valor (R$)" value={r.valor} disabled={idsDuplicados.has(r.id)} onChange={v => dispatch({ tipo: 'reserva', id: r.id, campo: 'valor', valor: v, nomeCatalogo: r.nome })} />
          {!original && <button type="button" className="botao icone perigo" aria-label={`Remover ${r.nome || 'reserva nova'} deste turno`} disabled={idsDuplicados.has(r.id)} title="Remove a linha somente deste turno; a caixinha e o histórico permanecem." onClick={() => { if (window.confirm(`Remover ${r.nome || 'esta reserva'} deste turno? A caixinha e o histórico serão mantidos.`)) dispatch({ tipo: 'remover', id: r.id }); }}>×</button>}
        </div>)}</div>
        <div className="total-linha" aria-live="polite"><span>Total das reservas do turno</span><strong data-testid="total-reservas">{moeda(conta.totalReservas)}</strong></div>
        <div className="nota">Depois de salvar, os nomes continuam disponíveis e os valores do próximo turno começam zerados.</div>
      </section>
      {(original?.reservaFevereiro || original?.reservaInvestimento) ? <section className="painel"><h2>Reservas do lançamento antigo</h2><div className="duas-colunas"><Valor label={dados.nomeReserva1} value={form.reserva1} onChange={v => campo('reserva1', v)} /><Valor label={dados.nomeReserva2} value={form.reserva2} onChange={v => campo('reserva2', v)} /></div></section> : null}
    </div>
    <aside className="pilha resumo-turno">
      <section className="painel">
        <p className="sobretitulo">EM TEMPO REAL</p><h2>Resumo do turno</h2>
        <dl className="detalhes" aria-live="polite">
          <div><dt>Faturamento bruto</dt><dd>{moeda(conta.faturamento)}</dd></div>
          <div><dt>Combustível</dt><dd>{moeda(conta.combustivel)}</dd></div>
          <div><dt>{dados.nomeReserva3}</dt><dd>{moeda(conta.acidente)}</dd></div>
          {conta.reservas.map(r => <div key={r.id} data-testid="resumo-reserva"><dt>{r.nome || 'Nova reserva — preencha o nome'}</dt><dd>{moeda(r.valor)}</dd></div>)}
          {conta.reserva1 > 0 && <div><dt>{dados.nomeReserva1}</dt><dd>{moeda(conta.reserva1)}</dd></div>}
          {conta.reserva2 > 0 && <div><dt>{dados.nomeReserva2}</dt><dd>{moeda(conta.reserva2)}</dd></div>}
          {Object.entries(conta.detalheFixos).map(([id, valor]) => <div key={id}><dt>{dados.custosFixos.find(c => c.id === id)?.nome || 'Custo fixo anterior'}</dt><dd>{moeda(valor)}</dd></div>)}
          {conta.saidas.map(s => <div key={s.id}><dt>{s.nome}</dt><dd>{moeda(s.valor)}</dd></div>)}
          <div className="despesas"><dt>Total separado e despesas</dt><dd>{moeda(conta.despesas)}</dd></div>
        </dl>
        <div className="saldo" data-saldo={sinalSaldo(conta.liquido)}><span>{onComando ? 'Saldo estimado do turno' : 'Saldo líquido do turno'}</span><strong data-testid="saldo-turno">{moeda(conta.liquido)}</strong></div>
        <p className="nota">Custos mensais divididos por {conta.dias} dias de trabalho. Reserva de acidente: R$ 0,038 × KM total.</p>
        {erro && <p role="alert" className="mensagem erro">{erro}</p>}
        <button type="submit" onClick={() => registrarEtapa('click')} className="botao primario largo" disabled={bloquearEnvio || processando || idsDuplicados.size > 0} aria-busy={processando}>{processando ? 'Salvando turno…' : original ? 'Salvar alterações' : 'Salvar turno'}</button>
        {original && <button type="button" className="botao secundario largo" onClick={onCancelar}>Cancelar edição</button>}
      </section>
    </aside>
  </form>;
}
