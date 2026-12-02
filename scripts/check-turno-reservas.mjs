import assert from 'node:assert/strict';
import { test } from 'node:test';
import { confirmarComando } from '../src/lib/executorFinanceiroServidor.ts';
import { calcularTurno, dadosPadrao, resumir } from '../src/lib/gestao.ts';
import { lerComandoFinanceiro, uuidFinanceiro } from '../src/lib/comandoFinanceiro.ts';
import { arredondarDecimalParaUnidades, arredondarReaisParaCentavos, reaisParaCentavos } from '../src/lib/centavosFinanceiros.ts';
import { saldoVerificavelEmCentavos } from '../src/lib/integridadeCaixinhas.ts';

const uid = 'motorista-teste';
const espacoId = '00000000-0000-4000-8000-000000000001';
const espaco = `espacosFinanceiros/${espacoId}`;
const financeiro = `users/${uid}/appData/main`;
const uuidReservaA = '11111111-1111-4111-8111-111111111111';
const uuidReservaB = '22222222-2222-4222-8222-222222222222';
const uuidOperacaoA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const uuidOperacaoB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const uuidOperacaoC = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const uuidOperacaoD = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const uuidOperacaoE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function bancoTeste(custosFixos = dadosPadrao().custosFixos) {
  const base = { ...dadosPadrao(), custosFixos, reservasDiarias: [], historico: [], _sync: { generation: 0, revision: 1 } };
  const documentos = new Map([
    [espaco, { proprietarioUid: uid, comandosFinanceiros: true, operacoesFinanceiras: ['turno', 'retirada'] }],
    [financeiro, base],
  ]);
  for (const custo of base.custosFixos) {
    const id = `fixo:${custo.id}`;
    documentos.set(`${espaco}/caixinhas/${encodeURIComponent(id)}`, { id, estado: 'ativa' });
  }
  for (const id of ['reserva1', 'reserva2', 'reserva3']) {
    const chave = `reserva-fixa:${id}`;
    documentos.set(`${espaco}/caixinhas/${encodeURIComponent(chave)}`, { id: chave, estado: 'ativa' });
  }
  return {
    documentos,
    tx: {
      get: async caminho => documentos.get(caminho),
      set: (caminho, valor) => {
        if (caminho === financeiro) documentos.set(caminho, { ...documentos.get(caminho), ...valor });
        else documentos.set(caminho, valor);
      },
      agora: () => 'agora-teste',
    },
  };
}

function comando(operacaoId, revisao, reservas, extra = {}) {
  return {
    operacaoId, geracao: 0, revisao,
    alteracao: {
      tipo: 'turno', data: '2026-11-26', faturamentoCentavos: 100000,
      combustivelCentavos: 10000, litrosCentesimos: 5000,
      kmTrabalhadoCentesimos: 3000, kmTotalCentesimos: 5000,
      reserva1Centavos: 0, reserva2Centavos: 0, reservas, ...extra,
    },
  };
}

async function salvar(banco, entrada) {
  return confirmarComando(banco.tx, uid, espacoId, financeiro, entrada, {
    atualizarCampos: true,
    criarCusto: true,
    criarReservaDiaria: true,
    validarSaldos: async () => {},
  });
}

test('adicionar, renomear e remover linhas mantém catálogo estável e credita cada turno uma vez', async () => {
  const banco = bancoTeste();
  const primeiro = comando(uuidOperacaoA, 1, [
    { id: uuidReservaA, nome: 'Viagem', valorCentavos: 3000 },
    { id: uuidReservaB, nome: 'Manutenção', valorCentavos: 0 },
  ]);
  assert.equal(uuidFinanceiro.test(primeiro.alteracao.reservas[0].id), true);
  await salvar(banco, primeiro);

  let atual = banco.documentos.get(financeiro);
  assert.equal(atual._sync.revision, 2);
  assert.deepEqual(atual.reservasDiarias, [
    { id: uuidReservaA, nome: 'Viagem', valor: 0 },
    { id: uuidReservaB, nome: 'Manutenção', valor: 0 },
  ]);
  assert.deepEqual(atual.historico[0].reservasDiariasDia, [
    { id: uuidReservaA, nome: 'Viagem', valor: 30 },
    { id: uuidReservaB, nome: 'Manutenção', valor: 0 },
  ]);
  assert.equal(banco.documentos.get(`${espaco}/caixinhas/diaria%3A${uuidReservaA}`).estado, 'ativa');
  assert.equal(banco.documentos.get(`${espaco}/caixinhas/diaria%3A${uuidReservaB}`).estado, 'ativa');
  const caixinhasAfetadas = banco.documentos.get(`${espaco}/operacoes/${uuidOperacaoA}`).caixinhas;
  assert.equal(caixinhasAfetadas.includes(`diaria:${uuidReservaA}`), true);
  assert.equal(caixinhasAfetadas.includes(`diaria:${uuidReservaB}`), true);

  // Reenvio do mesmo UUID devolve o recibo e não grava uma segunda movimentação.
  assert.equal((await salvar(banco, primeiro)).repetida, true);
  assert.equal(banco.documentos.get(financeiro).historico.length, 1);

  const segundo = comando(uuidOperacaoB, 2, [
    { id: uuidReservaA, nome: 'Férias', valorCentavos: 550 },
    { id: uuidReservaB, nome: 'Manutenção', valorCentavos: 1200 },
  ]);
  await salvar(banco, segundo);
  atual = banco.documentos.get(financeiro);
  assert.deepEqual(atual.historico[0].reservasDiariasDia, [
    { id: uuidReservaA, nome: 'Férias', valor: 5.5 },
    { id: uuidReservaB, nome: 'Manutenção', valor: 12 },
  ]);
  assert.deepEqual(atual.reservasDiarias, [
    { id: uuidReservaA, nome: 'Férias', valor: 0 },
    { id: uuidReservaB, nome: 'Manutenção', valor: 0 },
  ]);
  assert.equal(atual.historico[0].reservasDiariasDia[0].nome, 'Férias');
  assert.equal(atual.historico[1].reservasDiariasDia[0].nome, 'Viagem', 'O nome gravado no turno antigo permanece intacto.');
  assert.equal(resumir(atual.historico).reservas[uuidReservaA].valor, 35.5);
  assert.equal(resumir(atual.historico).reservas[uuidReservaB].valor, 12);
  assert.equal([...banco.documentos.keys()].filter(caminho => caminho === `${espaco}/caixinhas/diaria%3A${uuidReservaA}`).length, 1);

  const terceiro = comando(uuidOperacaoC, 3, [{ id: uuidReservaB, nome: 'Manutenção', valorCentavos: 0 }]);
  await salvar(banco, terceiro);
  atual = banco.documentos.get(financeiro);
  assert.equal(atual.historico[0].reservasDiariasDia.some(r => r.id === uuidReservaA), false,
    'Remover a linha deixa de provisionar somente neste turno.');
  assert.equal(atual.reservasDiarias.some(r => r.id === uuidReservaA && r.nome === 'Férias' && r.valor === 0), true,
    'A caixinha removida da linha permanece ativa para turnos futuros.');
  assert.equal(atual.historico.length, 3, 'Os registros financeiros anteriores são preservados.');
});

test('IDs repetidos no comando e IDs históricos reutilizados como novos cadastros são rejeitados', async () => {
  const banco = bancoTeste();
  await assert.rejects(
    salvar(banco, comando(uuidOperacaoA, 1, [
      { id: uuidReservaA, nome: 'Uma', valorCentavos: 0 },
      { id: uuidReservaA, nome: 'Outra', valorCentavos: 0 },
    ])),
    /IDs duplicados/,
  );
  const idLegado = '33333333-3333-4333-8333-333333333333';
  const original = banco.documentos.get(financeiro);
  original.historico = [{
    id: 'turno-legado', data: '26/11/2026', tipo: 'turno', faturamentoBruto: 0, totalDespesas: 0, liquido: 0,
    combustivel: 0, litros: 0, kmTrabalhado: 0, kmTotal: 0, reservaFevereiro: 0, reservaInvestimento: 0,
    reservaAcidente: 0, custosFixosDia: 0, detalheCustosFixosDia: {}, reservasDiariasDia: [{ id: idLegado, nome: 'Histórica', valor: 0 }], saidas: [],
  }];
  original._sync.revision = 1;
  await assert.rejects(
    salvar(banco, comando(uuidOperacaoB, 1, [{ id: idLegado, nome: 'Histórica', valorCentavos: 100 }])),
    /identidade permanente disponível/,
  );
  assert.equal(banco.documentos.get(financeiro).historico.length, 1, 'A operação recusada não altera o histórico.');
});

test('salva o cenário de 01/12/2026 em centavos, preserva litros e mantém os totais idênticos às movimentações', async () => {
  const custos = [
    { id: 'prestacao', nome: 'Prestação do carro', valorMensal: 2879.37 },
    { id: 'ipva', nome: 'IPVA', valorMensal: 110.89 },
    { id: 'seguro', nome: 'Seguro', valorMensal: 236.73 },
  ];
  const banco = bancoTeste(custos);
  const form = {
    data: '2026-12-01', faturamento: '465,11', combustivel: '110,02', litros: '25,647',
    kmTrabalhado: '240,00', kmTotal: '253,60', reserva1: '0', reserva2: '0',
    reservas: [
      { id: uuidReservaA, nome: 'Reserva', valor: '25,00' },
      { id: uuidReservaB, nome: 'Reserva adicional', valor: '0,00' },
    ],
  };

  assert.throws(() => reaisParaCentavos(25.647), /Valor monetário inválido ou fracionário/,
    'A conversão antiga de dinheiro rejeitava os litros informados no chamado.');
  assert.equal(arredondarDecimalParaUnidades(25.647, 3), 25647);
  assert.equal(arredondarReaisParaCentavos(0.005), 1, 'Entradas monetárias são arredondadas só na geração do lançamento.');

  const previa = calcularTurno(form, custos);
  assert.deepEqual(previa.detalheFixos, { prestacao: 110.75, ipva: 4.27, seguro: 9.11 });
  assert.equal(previa.acidente, 9.64);
  assert.equal(previa.despesas, 268.79);
  assert.equal(previa.liquido, 196.32);
  assert.equal(previa.litros, 25.647);

  const turno = {
    operacaoId: uuidOperacaoD, geracao: 0, revisao: 1,
    alteracao: {
      tipo: 'turno', data: '2026-12-01', faturamentoCentavos: 46511, combustivelCentavos: 11002,
      litrosMilesimos: 25647, kmTrabalhadoCentesimos: 24000, kmTotalCentesimos: 25360,
      reserva1Centavos: 0, reserva2Centavos: 0,
      reservas: [
        { id: uuidReservaA, nome: 'Reserva', valorCentavos: 2500 },
        { id: uuidReservaB, nome: 'Reserva adicional', valorCentavos: 0 },
      ],
    },
  };
  const decodificado = lerComandoFinanceiro(turno);
  assert.equal(decodificado.form.litros, '25.647');
  assert.equal(decodificado.form.kmTrabalhado, '240');
  assert.equal(decodificado.form.kmTotal, '253.6');

  await salvar(banco, turno);
  const gravado = banco.documentos.get(financeiro);
  const item = gravado.historico[0];
  assert.equal(item.faturamentoBruto, 465.11);
  assert.equal(item.combustivel, 110.02);
  assert.equal(item.litros, 25.647);
  assert.equal(item.kmTrabalhado, 240);
  assert.equal(item.kmTotal, 253.6);
  assert.equal(item.reservaAcidente, 9.64);
  assert.equal(item.custosFixosDia, 124.13);
  assert.equal(item.totalDespesas, 268.79);
  assert.equal(item.liquido, 196.32);
  const individuais = [item.combustivel, item.reservaAcidente, item.custosFixosDia,
    item.reservaFevereiro, item.reservaInvestimento,
    ...(item.reservasDiariasDia ?? []).map(reserva => reserva.valor), ...(item.saidas ?? []).map(saida => saida.valor)];
  assert.equal(individuais.map(reaisParaCentavos).reduce((total, valor) => total + valor, 0), reaisParaCentavos(item.totalDespesas));
  assert.equal(saldoVerificavelEmCentavos(gravado, `diaria:${uuidReservaA}`), 2500);
  assert.equal(saldoVerificavelEmCentavos(gravado, `diaria:${uuidReservaB}`), 0);
  assert.equal(saldoVerificavelEmCentavos(gravado, 'fixo:prestacao'), 11075);
  assert.equal(saldoVerificavelEmCentavos(gravado, 'fixo:ipva'), 427);
  assert.equal(saldoVerificavelEmCentavos(gravado, 'fixo:seguro'), 911);

  const saidaKelenn = {
    operacaoId: uuidOperacaoE, geracao: 0, revisao: 2,
    alteracao: { tipo: 'retirada', data: '2026-12-01', descricao: 'Saída KELENN', origem: 'principal', valorCentavos: 5000 },
  };
  await salvar(banco, saidaKelenn);
  const resumo = resumir(banco.documentos.get(financeiro).historico);
  assert.equal(resumo.despesas, 318.79);
  assert.equal(resumo.liquido, 146.32);

  assert.equal((await salvar(banco, turno)).repetida, true, 'Reenvio reutiliza o mesmo recibo de operação.');
  assert.equal(banco.documentos.get(financeiro).historico.length, 2, 'A repetição não cria terceiro lançamento.');
  assert.equal(saldoVerificavelEmCentavos(banco.documentos.get(financeiro), `diaria:${uuidReservaA}`), 2500);
});
