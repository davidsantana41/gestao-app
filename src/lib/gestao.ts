import type { SyncMetadata } from './syncSession';
import { arredondarDecimalParaUnidades, arredondarReaisParaCentavos, calcularReservaAcidenteEmCentavos,
  centavosParaReais, distribuirCentavos, reaisParaCentavos, somarCentavos, somarHistoricoEmCentavos,
  unidadesParaDecimal } from './centavosFinanceiros.ts';

export interface SaidaItem {
  id: string;
  nome: string;
  valor: number;
  origem: string; // 'principal', id da caixinha, 'reserva1', 'reserva2' ou 'reserva3'
}

export interface CustoFixoItem {
  id: string;
  nome: string;
  valorMensal: number;
  cor?: string;
}

export interface ReservaDiariaItem {
  id: string;
  nome: string;
  valor: number;
}

export type PontaTransferencia = 'principal' | `${'diaria' | 'fixo' | 'reserva-fixa'}:${string}`;
export interface TransferenciaInterna {
  origem: PontaTransferencia;
  destino: PontaTransferencia;
  nomeOrigem: string;
  nomeDestino: string;
  valor: number;
  descricao: string;
}


export interface DadosPersistidos {
  _sync?: SyncMetadata;
  reservasDiarias?: ReservaDiariaItem[];
  custosFixos: CustoFixoItem[];
  nomeReserva1: string;
  nomeReserva2: string;
  nomeReserva3: string;
  lembrete: string;
  historico: Lancamento[];
  modoEscuro: boolean;
}

export const moeda = (valor: number) => valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const decimal = (valor: number, casas = 2) => valor.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });
export const centavos = (valor: number) => centavosParaReais(arredondarReaisParaCentavos(valor));

export function numero(texto: string): number {
  const valor = texto.trim().replace(/\s/g, '');
  if (!valor) return 0;
  const normalizado = valor.includes(',') ? valor.replace(/\./g, '').replace(',', '.') : valor;
  return /^\d+(\.\d*)?$/.test(normalizado) && Number.isFinite(Number(normalizado)) ? Number(normalizado) : 0;
}

export function dataLocal(data = new Date()) {
  return `${data.getFullYear()}-${String(data.getMonth() + 1).padStart(2, '0')}-${String(data.getDate()).padStart(2, '0')}`;
}
export const dataBR = (iso: string) => iso.split('-').reverse().join('/');
export const dataISO = (br: string) => br.split('/').reverse().join('-');

export function dadosPadrao(): DadosPersistidos {
  return {
    custosFixos: [
      { id: '1', nome: 'Prestação do Carro', valorMensal: 2876.40, cor: '#3b82f6' },
      { id: '2', nome: 'IPVA', valorMensal: 111, cor: '#10b981' },
      { id: '3', nome: 'Seguro', valorMensal: 236.85, cor: '#8b5cf6' },
      { id: '4', nome: 'Troca de Óleo', valorMensal: 300, cor: '#f59e0b' },
      { id: '5', nome: 'violão', valorMensal: 200, cor: '#ec4899' },
    ],
    reservasDiarias: [], historico: [], lembrete: '', modoEscuro: true,
    nomeReserva1: 'Reserva Para Fevereiro', nomeReserva2: 'Reserva Para Investimento', nomeReserva3: 'Reserva de Acidente',
  };
}

// Mantém todos os registros e campos legados; não recalcula nem migra o histórico ao ler.
export function lerDados(valor: unknown): DadosPersistidos {
  if (!valor || typeof valor !== 'object' || Array.isArray(valor)) throw new Error('Formato de dados inválido.');
  const dados = valor as Partial<DadosPersistidos>;
  if (dados.historico !== undefined && !Array.isArray(dados.historico)) throw new Error('Histórico inválido.');
  if (dados.custosFixos !== undefined && !Array.isArray(dados.custosFixos)) throw new Error('Custos fixos inválidos.');
  return { ...dadosPadrao(), ...dados };
}

export interface ReservaFormulario { id: string; nome: string; valor: string }
export interface TurnoFormulario {
  data: string; faturamento: string; combustivel: string; litros: string; kmTrabalhado: string; kmTotal: string;
  reserva1: string; reserva2: string; reservas: ReservaFormulario[];
}
export function novoFormulario(reservas: ReservaDiariaItem[] = [], original?: Lancamento): TurnoFormulario {
  const texto = (valor: number | undefined) => valor ? String(valor).replace('.', ',') : '';
  const ativas = original
    ? (original.reservasDiariasDia ?? [])
    : reservas.filter(r => !r.id.startsWith('reserva-fixa:') && !r.id.startsWith('meta:') && (r as { estado?: string }).estado !== 'arquivada');
  return {
    data: original ? dataISO(original.data) : dataLocal(),
    faturamento: texto(original?.faturamentoBruto), combustivel: texto(original?.combustivel), litros: texto(original?.litros),
    kmTrabalhado: texto(original?.kmTrabalhado), kmTotal: texto(original?.kmTotal),
    reserva1: texto(original?.reservaFevereiro), reserva2: texto(original?.reservaInvestimento),
    reservas: ativas.map(r => ({ ...r, valor: original ? texto(r.valor) : '' })),
  };
}

export function rateioCustosFixosEmCentavos(custos: CustoFixoItem[], data: string, aplicar: boolean) {
  const [ano, mes, dia] = data.split('-').map(Number);
  const dias = datasTrabalhoNoMes(ano, mes - 1);
  const posicao = dias.indexOf(dia);
  if (!aplicar || posicao < 0) return Object.fromEntries(custos.map(c => [c.id, 0]));
  return Object.fromEntries(custos.map(c => {
    const mensal = reaisParaCentavos(c.valorMensal);
    return [c.id, distribuirCentavos(mensal, dias.length)[posicao]];
  }));
}

export function calcularTurno(form: TurnoFormulario, custos: CustoFixoItem[], original?: Lancamento, historico: Lancamento[] = [], diaJaRateadoConhecido?: boolean) {
  const [ano, mes] = form.data.split('-').map(Number);
  const dias = diasTrabalhoNoMes(ano, mes - 1);
  const faturamentoCentavos = arredondarReaisParaCentavos(numero(form.faturamento));
  const combustivelCentavos = arredondarReaisParaCentavos(numero(form.combustivel));
  const litrosMilesimos = arredondarDecimalParaUnidades(numero(form.litros), 3);
  const kmTrabalhadoCentesimos = arredondarDecimalParaUnidades(numero(form.kmTrabalhado), 2);
  const kmTotalCentesimos = arredondarDecimalParaUnidades(numero(form.kmTotal), 2);
  const reserva1Centavos = arredondarReaisParaCentavos(numero(form.reserva1));
  const reserva2Centavos = arredondarReaisParaCentavos(numero(form.reserva2));
  const reservasCentavos = form.reservas.map(r => arredondarReaisParaCentavos(numero(r.valor)));
  const temMovimento = Boolean(original) || [faturamentoCentavos, combustivelCentavos, kmTotalCentesimos,
    reserva1Centavos, reserva2Centavos, ...reservasCentavos].some(v => v > 0);
  const data = dataBR(form.data);
  const diaJaRateado = diaJaRateadoConhecido ?? historico.some(h => h.id !== original?.id && !h.estornadoPor && h.tipo === 'turno'
    && h.data === data && (h.custosFixosDia > 0 || Object.values(h.detalheCustosFixosDia ?? {}).some(v => v !== 0)));
  const detalheCentavos = original
    ? Object.fromEntries(Object.entries(original.detalheCustosFixosDia ?? {})
      .map(([id, valor]) => [id, arredondarReaisParaCentavos(valor)]))
    : rateioCustosFixosEmCentavos(custos, form.data, temMovimento && !diaJaRateado);
  const fixosCentavos = original
    ? Object.keys(detalheCentavos).length
      ? somarCentavos(Object.values(detalheCentavos))
      : arredondarReaisParaCentavos(original.custosFixosDia ?? 0)
    : somarCentavos(Object.values(detalheCentavos));
  const detalheFixos = Object.fromEntries(Object.entries(detalheCentavos)
    .map(([id, valor]) => [id, centavosParaReais(valor)]));
  const fixos = centavosParaReais(fixosCentavos);
  const reservas = form.reservas.map((r, indice) => ({
    id: r.id, nome: r.nome.trim(), valor: centavosParaReais(reservasCentavos[indice]),
  }));
  const totalReservasCentavos = somarCentavos(reservasCentavos);
  const totalReservas = centavosParaReais(totalReservasCentavos);
  const combustivel = centavosParaReais(combustivelCentavos);
  const litros = unidadesParaDecimal(litrosMilesimos, 3);
  const km = unidadesParaDecimal(kmTrabalhadoCentesimos, 2);
  const kmTotal = unidadesParaDecimal(kmTotalCentesimos, 2);
  const acidenteCentavos = calcularReservaAcidenteEmCentavos(kmTotalCentesimos);
  const acidente = centavosParaReais(acidenteCentavos);
  const reserva1 = centavosParaReais(reserva1Centavos), reserva2 = centavosParaReais(reserva2Centavos);
  const saidas = (original?.saidas ?? []).map(saida => ({ ...saida,
    valor: centavosParaReais(arredondarReaisParaCentavos(saida.valor)) }));
  const saidasCentavos = saidas.map(saida => reaisParaCentavos(saida.valor));
  const despesasCentavos = somarCentavos([combustivelCentavos, fixosCentavos, totalReservasCentavos,
    acidenteCentavos, reserva1Centavos, reserva2Centavos, ...saidasCentavos]);
  const despesas = centavosParaReais(despesasCentavos);
  const liquido = centavosParaReais(somarCentavos([faturamentoCentavos, -despesasCentavos]));
  return { dias, faturamento: centavosParaReais(faturamentoCentavos), detalheFixos, fixos, reservas, totalReservas,
    combustivel, litros, km, kmTotal, acidente, reserva1, reserva2, saidas,
    precoLitro: litros > 0 ? combustivel / litros : 0,
    consumo: litros > 0 ? km / litros : 0,
    despesas, liquido };
}

export function criarTurno(form: TurnoFormulario, custos: CustoFixoItem[], id: string, original?: Lancamento, historico: Lancamento[] = []): Lancamento {
  const c = calcularTurno(form, custos, original, historico);
  return { ...original, id, data: dataBR(form.data), diaSemana: new Date(`${form.data}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long' }), tipo: 'turno',
    faturamentoBruto: c.faturamento, combustivel: c.combustivel, litros: c.litros, kmTrabalhado: c.km, kmTotal: c.kmTotal,
    reservaFevereiro: c.reserva1, reservaInvestimento: c.reserva2, reservaAcidente: c.acidente,
    custosFixosDia: c.fixos, detalheCustosFixosDia: c.detalheFixos, reservasDiariasDia: c.reservas,
    saidas: c.saidas, totalDespesas: c.despesas, liquido: c.liquido };
}

export function resultado(item: Lancamento) {
  if (item.estornadoPor) return { despesas: 0, liquido: 0 };
  if (item.tipo === 'transferencia-interna') {
    const valor = item.transferenciaInterna?.valor ?? 0;
    return {
      despesas: 0,
      liquido: (item.transferenciaInterna?.origem === 'principal' ? -valor : 0)
        + (item.transferenciaInterna?.destino === 'principal' ? valor : 0),
    };
  }
  // Retiradas de dinheiro já separado não descontam o saldo principal outra vez.
  const despesas = item.tipo === 'avulso_saida' ? centavosParaReais(somarHistoricoEmCentavos(
    (item.saidas ?? []).filter(r => r.origem === 'principal').map(r => r.valor),
  )) : item.totalDespesas;
  return { despesas, liquido: item.tipo === 'avulso_saida' ? -despesas : item.liquido };
}

export function resumir(historico: Lancamento[]) {
  const dias = new Set<string>();
  const faturamentos: number[] = [], despesasHistoricas: number[] = [], liquidos: number[] = [], combustiveis: number[] = [];
  let km = 0, litros = 0;
  const caixinhasMovimentos: Record<string, number[]> = {};
  const reservasMovimentos: Record<string, { nome: string; valores: number[] }> = {};
  const acumular = (destino: Record<string, number[]>, id: string, valor: number) => {
    (destino[id] ??= []).push(valor);
  };
  for (const h of historico) {
    if (h.estornadoPor) continue;
    const r = resultado(h);
    faturamentos.push(h.faturamentoBruto); despesasHistoricas.push(r.despesas); liquidos.push(r.liquido);
    combustiveis.push(h.combustivel); km += h.kmTrabalhado || 0; litros += h.litros || 0;
    if (h.tipo === 'turno') dias.add(h.data);
    for (const [id, valor] of Object.entries(h.detalheCustosFixosDia ?? {})) acumular(caixinhasMovimentos, id, valor);
    for (const reserva of h.reservasDiariasDia ?? []) {
      const id = reserva.id || `nome:${reserva.nome}`;
      reservasMovimentos[id] ??= { nome: reserva.nome || 'Reserva antiga sem nome', valores: [] };
      reservasMovimentos[id].valores.push(reserva.valor);
    }
    for (const [id, valor] of [['reserva1', h.reservaFevereiro], ['reserva2', h.reservaInvestimento], ['reserva3', h.reservaAcidente]] as const) {
      acumular(caixinhasMovimentos, id, valor || 0);
    }
    for (const saida of h.saidas ?? []) {
      if (saida.origem === 'principal') continue;
      if (saida.origem.startsWith('diaria:')) {
        const id = saida.origem.slice(7);
        reservasMovimentos[id] ??= { nome: saida.nome, valores: [] };
        reservasMovimentos[id].valores.push(-saida.valor);
      } else acumular(caixinhasMovimentos, saida.origem, -saida.valor);
    }
  }
  const somarValores = (valores: number[]) => centavosParaReais(somarHistoricoEmCentavos(valores));
  const caixinhas = Object.fromEntries(Object.entries(caixinhasMovimentos).map(([id, valores]) => [id, somarValores(valores)]));
  const reservas = Object.fromEntries(Object.entries(reservasMovimentos).map(([id, reserva]) => [id,
    { nome: reserva.nome, valor: somarValores(reserva.valores) },
  ]));
  const faturamento = somarValores(faturamentos);
  const despesas = somarValores(despesasHistoricas);
  const liquido = somarValores(liquidos);
  const combustivel = somarValores(combustiveis);
  return { faturamento, despesas, liquido, combustivel, km, litros, dias: dias.size, caixinhas, reservas };
}

export function calcularSaldosFinanceiros(historico: Lancamento[], saldoReservadoCentavos?: number | null,
  resumoConhecido?: ReturnType<typeof resumir>) {
  const dados = resumoConhecido ?? resumir(historico);
  const principalCentavos = reaisParaCentavos(dados.liquido);
  const reservadoCentavos = saldoReservadoCentavos === undefined
    ? somarHistoricoEmCentavos([
      ...Object.values(dados.caixinhas),
      ...Object.values(dados.reservas).map(reserva => reserva.valor),
    ])
    : saldoReservadoCentavos;
  return {
    principalCentavos,
    reservadoCentavos,
    consolidadoCentavos: reservadoCentavos === null ? null : somarCentavos([principalCentavos, reservadoCentavos]),
  };
}

export interface Lancamento {
  id: string;
  data: string; // Formato DD/MM/AAAA
  diaSemana: string;
  descricao?: string;
  depositoCaixinha?: string;
  estornadoPor?: string;
  motivoEstorno?: string;
  tipo: 'turno' | 'avulso_saida' | 'avulso_entrada' | 'transferencia-interna';
  transferenciaInterna?: TransferenciaInterna;
  confirmadoEm?: unknown;
  faturamentoBruto: number;
  combustivel: number;
  litros: number;
  kmTrabalhado: number;
  kmTotal: number;
  reservaFevereiro: number;
  reservaInvestimento: number;
  reservaAcidente: number;
  custosFixosDia: number; 
  detalheCustosFixosDia?: { [id: string]: number };
  reservasDiariasDia?: ReservaDiariaItem[];
  saidas: SaidaItem[];
  totalDespesas: number;
  liquido: number;
}


function dataPascoa(ano: number): Date {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(ano, mes - 1, dia);
}

export function diasTrabalhoNoMes(ano: number, mes: number): number {
  return Math.max(datasTrabalhoNoMes(ano, mes).length, 1);
}

export function datasTrabalhoNoMes(ano: number, mes: number): number[] {
  const feriados = new Set([
    '01-01', '04-21', '05-01', '09-07', '10-12',
    '11-02', '11-15', '11-20', '12-25',
  ]);
  const sextaSanta = dataPascoa(ano);
  sextaSanta.setDate(sextaSanta.getDate() - 2);
  const totalDias = new Date(ano, mes + 1, 0).getDate();
  const dias: number[] = [];
  for (let dia = 1; dia <= totalDias; dia++) {
    const data = new Date(ano, mes, dia);
    if (data.getDay() === 0) continue;
    const chave = `${String(mes + 1).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
    const ehSextaSanta = data.getMonth() === sextaSanta.getMonth() && data.getDate() === sextaSanta.getDate();
    if (!feriados.has(chave) && !ehSextaSanta) dias.push(dia);
  }
  return dias;
}

