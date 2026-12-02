const limiteSeguro = BigInt(Number.MAX_SAFE_INTEGER);

function validarEscala(casas: number) {
  if (!Number.isSafeInteger(casas) || casas < 0 || casas > 6) throw new Error('Escala decimal inválida.');
}

/** Converte um decimal para unidades inteiras na escala indicada, arredondando empates para longe de zero. */
export function arredondarDecimalParaUnidades(valor: number, casas: number): number {
  validarEscala(casas);
  if (typeof valor !== 'number' || !Number.isFinite(valor)) throw new Error('Valor decimal inválido.');
  const partes = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(valor));
  if (!partes) throw new Error('Valor decimal inválido.');
  const [, sinal, inteira, fracao = '', expoenteTexto = '0'] = partes;
  const expoente = Number(expoenteTexto) - fracao.length + casas;
  if (!Number.isSafeInteger(expoente) || Math.abs(expoente) > 308) throw new Error('Precisão decimal fora do limite seguro.');
  const digitos = BigInt(inteira + fracao);
  let absoluto: bigint;
  if (expoente >= 0) {
    absoluto = digitos * BigInt(10) ** BigInt(expoente);
  } else {
    const divisor = BigInt(10) ** BigInt(-expoente);
    const quociente = digitos / divisor;
    const resto = digitos % divisor;
    absoluto = quociente + BigInt(resto * BigInt(2) >= divisor);
  }
  if (absoluto > limiteSeguro) throw new Error('Valor decimal fora do limite seguro.');
  const resultado = Number(absoluto);
  return sinal === '-' ? -resultado : resultado;
}

/** Arredonda uma entrada monetária para centavos; use reaisParaCentavos para validar valores já contabilizados. */
export function arredondarReaisParaCentavos(valor: number): number {
  return arredondarDecimalParaUnidades(valor, 2);
}

/** Converte unidades inteiras para decimal sem passar pela validação monetária. */
export function unidadesParaDecimal(unidades: number, casas: number): number {
  validarEscala(casas);
  if (!Number.isSafeInteger(unidades)) throw new Error('Unidades decimais inválidas.');
  return unidades / (10 ** casas);
}

/** Reserva de acidente: R$ 0,038 por km, com km recebidos em centésimos. */
export function calcularReservaAcidenteEmCentavos(kmCentesimos: number): number {
  if (!Number.isSafeInteger(kmCentesimos) || kmCentesimos < 0) throw new Error('Quilometragem inválida.');
  return arredondarRazaoEmCentavos(kmCentesimos * 38, 1000);
}

export function somarCentavos(valores: Iterable<number>): number {
  let total = BigInt(0);
  for (const valor of valores) {
    if (!Number.isSafeInteger(valor)) throw new Error('Valor em centavos inválido.');
    total += BigInt(valor);
  }
  if (total < -limiteSeguro || total > limiteSeguro) throw new Error('Total em centavos fora do limite seguro.');
  return Number(total);
}

/** Mantém a precisão dos rateios legados e arredonda apenas o total, em centavos. */
export function somarHistoricoEmCentavos(valores: Iterable<number>): number {
  let total = BigInt(0);
  let escala = 0;
  for (const valor of valores) {
    const partes = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(valor));
    if (!partes || !Number.isSafeInteger(Math.round(valor * 100))) throw new Error('Valor histórico inválido.');
    const [, sinal, inteiro, decimal = '', notacao = '0'] = partes;
    const expoente = Number(notacao) - decimal.length + 2;
    if (Math.abs(expoente) > 308) throw new Error('Precisão histórica fora do limite seguro.');
    if (expoente < escala) {
      total *= BigInt(10) ** BigInt(escala - expoente);
      escala = expoente;
    }
    total += BigInt(sinal + inteiro + decimal) * BigInt(10) ** BigInt(expoente - escala);
  }
  const divisor = BigInt(10) ** BigInt(-escala);
  const absoluto = total < BigInt(0) ? -total : total;
  const arredondado = (absoluto + divisor / BigInt(2)) / divisor;
  if (arredondado > limiteSeguro) throw new Error('Total histórico fora do limite seguro.');
  return Number(total < BigInt(0) ? -arredondado : arredondado);
}

/** Aceita apenas valores cujo decimal armazenado já representa centavos exatos. */
export function reaisParaCentavos(valor: unknown): number {
  const decimal = typeof valor === 'number' ? /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(valor)) : null;
  if (!decimal) {
    throw new Error('Valor monetário inválido ou fracionário. Conciliação necessária.');
  }
  const [, sinal, inteira, fracao = ''] = decimal;
  const centavos = Number(sinal + inteira + fracao.padEnd(2, '0'));
  if (!Number.isSafeInteger(centavos) || centavos / 100 !== valor
      || (centavos - 1) / 100 === valor || (centavos + 1) / 100 === valor) {
    throw new Error('Valor monetário fora do limite seguro. Conciliação necessária.');
  }
  return centavos || 0;
}

export function centavosParaReais(centavos: number): number {
  const reais = centavos / 100;
  if (!Number.isSafeInteger(centavos) || reaisParaCentavos(reais) !== centavos) {
    throw new Error('Total em reais fora do limite seguro.');
  }
  return reais;
}

/** Para numerador e denominador inteiros, arredonda empates para longe de zero. */
export function arredondarRazaoEmCentavos(numerador: number, denominador: number): number {
  if (!Number.isSafeInteger(numerador) || !Number.isSafeInteger(denominador) || denominador <= 0) {
    throw new Error('Razão monetária inválida.');
  }
  const absoluto = BigInt(Math.abs(numerador));
  const divisor = BigInt(denominador);
  const parte = Number(absoluto / divisor + BigInt((absoluto % divisor) * BigInt(2) >= divisor));
  return numerador < 0 && parte > 0 ? -parte : parte;
}

export function distribuirCentavos(total: number, parcelas: number): number[] {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(parcelas) || parcelas < 1 || parcelas > 31) {
    throw new Error('Rateio em centavos inválido.');
  }
  const resto = total % parcelas;
  const parte = (total - resto) / parcelas;
  return Array.from({ length: parcelas }, (_, indice) => parte + Number(indice < resto));
}
