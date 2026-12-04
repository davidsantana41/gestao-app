import 'server-only';

import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { getVercelOidcToken } from '@vercel/oidc';
import { applicationDefault, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { uuidFinanceiro } from './comandoFinanceiro';
import { confirmarComando, ErroServico, type TransacaoFinanceira } from './executorFinanceiroServidor';
import { lerDados } from './gestao';
import { acaoDeCaixinha, confirmarCaixinha, consultarCaixinhas, validarSaldoOrigemTransferencia, validarSaldosConciliados, type TransacaoCatalogo } from './gestaoCaixinhasServidor';
import { criarAutenticadorFirebase } from './identidadeFinanceiraServidor';

const projeto = 'appcar-a0886';
const nomeApp = 'appcar-financeiro-producao';
type Registro = Record<string, unknown>;
let validacaoOidc: Promise<unknown> | undefined;
let proximaValidacao = 0;

type MedidasTransacao = { leituraMs: number; processamentoMs: number; leiturasAtivas: number; inicioLeitura?: number };

function arredondarMs(valor: number) { return Math.max(0, Math.round(valor)); }

function relatarDesempenho(fluxo: string, autenticacaoMs: number, inicioTransacao: number, sucesso: boolean,
  execucoesTransacao: number, medidas: MedidasTransacao) {
  console.info('[financeiro-performance]', {
    fluxo, autenticacaoMs: arredondarMs(autenticacaoMs), leituraMs: arredondarMs(medidas.leituraMs),
    processamentoMs: arredondarMs(medidas.processamentoMs),
    transacaoFinanceiraMs: arredondarMs(performance.now() - inicioTransacao), sucesso,
    tentativasTransacao: execucoesTransacao, repeticoesTransacao: Math.max(0, execucoesTransacao - 1),
  });
}

async function lerDocumento(db: Firestore, tx: Transaction, medidas: MedidasTransacao, caminho: string) {
  iniciarLeitura(medidas);
  try { return await tx.get(db.doc(caminho)); }
  finally { finalizarLeitura(medidas); }
}

function iniciarLeitura(medidas: MedidasTransacao) {
  if (medidas.leiturasAtivas++ === 0) medidas.inicioLeitura = performance.now();
}

function finalizarLeitura(medidas: MedidasTransacao) {
  if (--medidas.leiturasAtivas === 0 && medidas.inicioLeitura !== undefined) {
    medidas.leituraMs += performance.now() - medidas.inicioLeitura;
    medidas.inicioLeitura = undefined;
  }
}

function listarColecao(db: Firestore, tx: Transaction, medidas: MedidasTransacao): TransacaoCatalogo['listar'] {
  return async (caminho, filtro) => {
    const colecao = db.collection(caminho);
    const consulta = filtro ? colecao.where(filtro.campo, filtro.operador, filtro.valor) : colecao;
    iniciarLeitura(medidas);
    try { return (await tx.get(consulta)).docs.map(doc => doc.data()); }
    finally { finalizarLeitura(medidas); }
  };
}

let caminhoToken: string | undefined;
async function prepararCredencialVercel() {
  if (process.env.VERCEL_ENV !== 'production') return;
  const audience = process.env.APPCAR_FIREBASE_OIDC_AUDIENCE;
  const conta = process.env.APPCAR_FIREBASE_OIDC_SERVICE_ACCOUNT;
  if (!audience || !/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[\w-]+\/providers\/[\w-]+$/.test(audience)
      || !conta?.endsWith('@' + projeto + '.iam.gserviceaccount.com') || !/^[a-z0-9-]+@[a-z0-9.-]+$/.test(conta)) {
    throw new ErroServico(503, 'Identidade do serviço financeiro não configurada.');
  }
  const token = await getVercelOidcToken();
  if (!caminhoToken) {
    const diretorio = mkdtempSync(join(tmpdir(), 'appcar-firebase-'));
    caminhoToken = join(diretorio, 'token');
    const config = join(diretorio, 'adc.json');
    writeFileSync(config, JSON.stringify({
      type: 'external_account', audience,
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      token_url: 'https://sts.googleapis.com/v1/token',
      service_account_impersonation_url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + conta + ':generateAccessToken',
      credential_source: { file: caminhoToken, format: { type: 'text' } },
    }), { mode: 0o600 });
    process.env.GOOGLE_APPLICATION_CREDENTIALS = config;
  }
  const temporario = caminhoToken + '.tmp';
  writeFileSync(temporario, token, { mode: 0o600 });
  renameSync(temporario, caminhoToken);
}

async function infraestrutura() {
  if (process.env.NODE_ENV !== 'production'
      || (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')
      || process.env.APPCAR_FINANCEIRO_PRODUCAO !== '1' || process.env.APPCAR_FIREBASE_PROJECT_ID !== projeto
      || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_EMULATOR_HUB) {
    throw new ErroServico(503, 'Serviço financeiro de produção desabilitado.');
  }

  await prepararCredencialVercel();
  const app = getApps().find(item => item.name === nomeApp)
    ?? initializeApp({ projectId: projeto, credential: applicationDefault() }, nomeApp);
  if (app.options.projectId !== projeto) throw new ErroServico(503, 'Projeto financeiro divergente.');
  if (process.env.VERCEL_ENV === 'production') {
    if (!validacaoOidc || Date.now() >= proximaValidacao) {
      proximaValidacao = Date.now() + 30_000;
      validacaoOidc = applicationDefault().getAccessToken().then(() => {
        proximaValidacao = Date.now() + 5 * 60_000;
      }).catch(() => {
        throw new ErroServico(503, 'A identidade do serviço financeiro não pôde ser validada.', 'oidc-indisponivel');
      });
    }
    await validacaoOidc;
  }
  const adminAuth = getAuth(app);
  return {
    db: getFirestore(app),
    agora: FieldValue.serverTimestamp,
    autenticar: criarAutenticadorFirebase({
      async verifyIdToken(token, revogacao) {
        const identidade = await adminAuth.verifyIdToken(token, revogacao);
        if (!identidade.firebase?.sign_in_provider || identidade.firebase.sign_in_provider === 'anonymous') {
          throw new Error('Identidade não autorizada.');
        }
        return identidade;
      },
    }, projeto),
  };
}

async function autenticarRequisicao(cabecalho: string | undefined) {
  const infra = await infraestrutura();
  try {
    const { uid } = await infra.autenticar(cabecalho);
    if (!uidValido(uid)) throw new Error('UID inválido.');
    return { ...infra, uid };
  } catch { throw new ErroServico(401, 'Sessão inválida ou revogada.'); }
}

const etapasDiagnosticoTurno = new Set([
  'click', 'native-validation-blocked', 'submit', 'blocked', 'duplicate-reservation',
  'empty-reservation-name', 'invalid-kilometers', 'empty-turn', 'duplicate-date-canceled',
  'request-start', 'request-no-response', 'server-response', 'operation-unconfirmed',
  'blocked-writing-suspended', 'blocked-offline', 'blocked-service-checking',
  'blocked-service-unavailable', 'blocked-operation-in-progress', 'blocked-other',
  'blocked-duplicate-identifiers',
  'auth-client', 'confirmation-client', 'ui-update-client',
]);
const etapasComDuracao = new Set(['auth-client', 'confirmation-client', 'ui-update-client']);

export async function registrarDiagnosticoTurnoReal(authorization: string | undefined, entrada: unknown) {
  await autenticarRequisicao(authorization);
  if (!entrada || typeof entrada !== 'object' || Array.isArray(entrada)) throw new ErroServico(400, 'Diagnóstico inválido.');
  const evento = entrada as Record<string, unknown>;
  const chaves = Object.keys(evento);
  if ((chaves.length !== 2 && chaves.length !== 3)
      || chaves.some(chave => !['tentativa', 'etapa', 'duracaoMs'].includes(chave))
      || !uuidFinanceiro.test(String(evento.tentativa))
      || typeof evento.etapa !== 'string' || !etapasDiagnosticoTurno.has(evento.etapa)) {
    throw new ErroServico(400, 'Diagnóstico inválido.');
  }
  if (chaves.length === 3 && (!etapasComDuracao.has(evento.etapa) || !Number.isFinite(evento.duracaoMs)
      || !Number.isInteger(evento.duracaoMs) || (evento.duracaoMs as number) < 0 || (evento.duracaoMs as number) > 120_000)) {
    throw new ErroServico(400, 'Diagnóstico inválido.');
  }
  console.info('[diagnostico-turno]', {
    tentativa: evento.tentativa, etapa: evento.etapa,
    ...(chaves.length === 3 && { duracaoMs: evento.duracaoMs }),
  });
  return { registrado: true };
}

function uidValido(uid: string) {
  return /^[A-Za-z0-9_-]{1,128}$/.test(uid);
}

function espacoIntegrado(marcador: Registro) {
  if (marcador.contrato !== 'appdata-v1' || typeof marcador.espacoId !== 'string'
      || !uuidFinanceiro.test(marcador.espacoId)
      || (marcador.estado !== 'ativo' && marcador.estado !== 'suspenso')) {
    throw new ErroServico(503, 'O espaço está em preparação. A gravação está bloqueada.');
  }
  return marcador.espacoId;
}

function versaoValida(dados: Registro | undefined) {
  const sync = dados?._sync as { generation?: number; revision?: number } | undefined;
  return sync && typeof sync.generation === 'number' && Number.isSafeInteger(sync.generation) && sync.generation >= 0
    && typeof sync.revision === 'number' && Number.isSafeInteger(sync.revision) && sync.revision >= 0;
}

export async function consultarFinanceiroReal(authorization: string | undefined, titular: string | null, resolverDestino = false) {
  const inicioAutenticacao = performance.now();
  const { db, uid } = await autenticarRequisicao(authorization);
  const autenticacaoMs = performance.now() - inicioAutenticacao;
  const owner = titular ?? uid;
  if (!uidValido(owner)) throw new ErroServico(400, 'Espaço inválido.');
  const inicioTransacao = performance.now();
  let execucoesTransacao = 0;
  const medidas: MedidasTransacao = { leituraMs: 0, processamentoMs: 0, leiturasAtivas: 0 };
  try {
  const resultado = await db.runTransaction(async tx => {
    execucoesTransacao += 1;
    const inicioProcessamento = performance.now();
    const leituraInicial = medidas.leituraMs;
    try {
    const ler = async (caminho: string) => (await lerDocumento(db, tx, medidas, caminho)).data();
    if (owner !== uid) {
      const convite = await ler('shareInvites/' + owner);
      if (convite?.ownerUid !== owner || convite.partnerUid !== uid || convite.status !== 'active') {
        throw new ErroServico(403, 'Consulta não autorizada neste espaço.');
      }
    }
    const marcador = await ler('financeiroIntegrado/' + owner);
    if (!marcador) return { modo: 'legado' as const };
    const espacoId = espacoIntegrado(marcador);
    const espaco = 'espacosFinanceiros/' + espacoId;
    const [controle, dados] = await Promise.all([
      ler(espaco),
      resolverDestino ? Promise.resolve(undefined) : ler('users/' + owner + '/appData/main'),
    ]);
    if (controle?.proprietarioUid !== owner) throw new ErroServico(503, 'Titularidade do espaço não confirmada.');
    if (resolverDestino) return { modo: 'integrado' as const, espacoId };
    if (!versaoValida(dados)) throw new ErroServico(503, 'Base financeira sem versão compatível.');
    const financeiro = lerDados(dados);
    const proprietario = owner === uid;
    const gravavel = proprietario && marcador.estado === 'ativo' && controle.comandosFinanceiros === true;
    const caixinhas = await consultarCaixinhas({ listar: listarColecao(db, tx, medidas) }, espaco, financeiro, proprietario);
    const acoes = gravavel && Array.isArray(controle.operacoesFinanceiras)
      ? controle.operacoesFinanceiras.filter(acao => acaoDeCaixinha(acao) || acao === 'deposito-caixinha' || acao === 'retirada') : [];
    const financeiroVisivel = proprietario ? financeiro : {
      _sync: financeiro._sync,
      historico: financeiro.historico.map(item => {
        const { motivoEstorno, ...visivel } = item;
        return motivoEstorno === undefined ? item : visivel;
      }),
      modoEscuro: financeiro.modoEscuro,
      lembrete: '',
      nomeReserva1: financeiro.nomeReserva1,
      nomeReserva2: financeiro.nomeReserva2,
      nomeReserva3: financeiro.nomeReserva3,
      reservasDiarias: financeiro.reservasDiarias?.map(({ id, nome, valor }) => ({ id, nome, valor })),
      custosFixos: financeiro.custosFixos.map(({ id, nome, valorMensal, cor }) => ({ id, nome, valorMensal, cor })),
    };
    return { modo: 'integrado' as const, espacoId, gravavel, financeiro: financeiroVisivel, caixinhas: { ...caixinhas, acoes } };
    } finally {
      medidas.processamentoMs += Math.max(0, performance.now() - inicioProcessamento - (medidas.leituraMs - leituraInicial));
    }
  });
  relatarDesempenho(resolverDestino ? 'resolver-destino' : 'consulta-financeira', autenticacaoMs, inicioTransacao, true, execucoesTransacao, medidas);
  return resultado;
  } catch (erro) {
    relatarDesempenho(resolverDestino ? 'resolver-destino' : 'consulta-financeira', autenticacaoMs, inicioTransacao, false, execucoesTransacao, medidas);
    throw erro;
  }
}

export async function consultarOperacaoFinanceiraReal(authorization: string | undefined, contaFila: string | null,
  espacoId: string, operacaoId: string) {
  if (!uuidFinanceiro.test(espacoId) || !uuidFinanceiro.test(operacaoId)) throw new ErroServico(400, 'Identificador invÃ¡lido.');
  const { db, uid } = await autenticarRequisicao(authorization);
  if (contaFila !== uid) throw new ErroServico(403, 'A sessÃ£o pertence a outra conta.', 'conta-divergente');
  return db.runTransaction(async tx => {
    const marker = (await tx.get(db.doc('financeiroIntegrado/' + uid))).data();
    if (!marker || espacoIntegrado(marker) !== espacoId) throw new ErroServico(403, 'EspaÃ§o integrado nÃ£o autorizado.');
    const controle = (await tx.get(db.doc('espacosFinanceiros/' + espacoId))).data();
    if (controle?.proprietarioUid !== uid) throw new ErroServico(403, 'Titularidade do espaÃ§o nÃ£o confirmada.');
    const registro = (await tx.get(db.doc('espacosFinanceiros/' + espacoId + '/operacoes/' + operacaoId))).data();
    if (!registro) return { estado: 'nao-confirmada' as const, operacaoId };
    if (registro.autorUid !== uid || registro.espacoId !== espacoId || registro.id !== operacaoId
        || !Number.isSafeInteger(registro.revisao)) throw new ErroServico(503, 'Registro da operaÃ§Ã£o incompatÃ­vel.');
    return { estado: 'confirmada' as const, operacaoId, revisao: registro.revisao as number };
  });
}

export async function gravarFinanceiroReal(authorization: string | undefined, contaFila: string | null,
  espacoId: string, entrada: unknown, incluirFinanceiroNoRecibo = false) {
  if (!uuidFinanceiro.test(espacoId)) throw new ErroServico(400, 'Espaço inválido.');
  const inicioAutenticacao = performance.now();
  const { db, uid, agora } = await autenticarRequisicao(authorization);
  const autenticacaoMs = performance.now() - inicioAutenticacao;
  if (contaFila !== uid) throw new ErroServico(403, 'A sessão pertence a outra conta.', 'conta-divergente');
  const inicioTransacao = performance.now();
  let execucoesTransacao = 0;
  const medidas: MedidasTransacao = { leituraMs: 0, processamentoMs: 0, leiturasAtivas: 0 };
  try {
  const recibo = await db.runTransaction(async tx => {
    execucoesTransacao += 1;
    const inicioProcessamento = performance.now();
    const leituraInicial = medidas.leituraMs;
    try {
    const caminho = 'users/' + uid + '/appData/main';
    const leituras = new Map<string, Promise<Registro | undefined>>();
    const get: TransacaoFinanceira['get'] = caminho => {
      let leitura = leituras.get(caminho);
      if (!leitura) {
        leitura = lerDocumento(db, tx, medidas, caminho).then(documento => documento.data());
        leituras.set(caminho, leitura);
      }
      return leitura;
    };
    const marcador = await get('financeiroIntegrado/' + uid);
    if (!marcador || espacoIntegrado(marcador) !== espacoId) throw new ErroServico(403, 'Espaço integrado não autorizado.');
    if (marcador.estado !== 'ativo') throw new ErroServico(503, 'Envios suspensos neste espaço.');
    const documento = await get(caminho);
    if (!versaoValida(documento)) throw new ErroServico(503, 'Base financeira sem versão compatível.');
    const adaptador: TransacaoCatalogo = {
      get,
      listar: listarColecao(db, tx, medidas),
      set: (destino, dados) => {
        if (destino === caminho) tx.set(db.doc(destino), dados, { mergeFields: Object.keys(dados) });
        else tx.set(db.doc(destino), dados);
      },
      agora,
    };
    const espaco = 'espacosFinanceiros/' + espacoId;
    const tipo = (entrada as { alteracao?: { tipo?: unknown } } | null)?.alteracao?.tipo;
    if (acaoDeCaixinha(tipo)) return await confirmarCaixinha(adaptador, uid, espaco, caminho, entrada);
    return await confirmarComando(adaptador, uid, espacoId, caminho, entrada, {
      atualizarCampos: true, criarCusto: true, criarReservaDiaria: true, incluirFinanceiroNoRecibo,
      validarSaldoOrigemTransferencia: (antes, id, valor) => validarSaldoOrigemTransferencia(adaptador, espaco, antes, id, valor),
      validarSaldos: (antes, depois, ids) => validarSaldosConciliados(adaptador, espaco, antes, depois, ids),
    });
    } finally {
      medidas.processamentoMs += Math.max(0, performance.now() - inicioProcessamento - (medidas.leituraMs - leituraInicial));
    }
  });
  relatarDesempenho('gravacao-financeira', autenticacaoMs, inicioTransacao, true, execucoesTransacao, medidas);
  return recibo;
  } catch (erro) {
    relatarDesempenho('gravacao-financeira', autenticacaoMs, inicioTransacao, false, execucoesTransacao, medidas);
    throw erro;
  }
}
