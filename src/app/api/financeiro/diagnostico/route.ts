import { registrarDiagnosticoTurnoReal } from '@/lib/financeiroProducaoServidor';
import { ErroServico } from '@/lib/executorFinanceiroServidor';

export const runtime = 'nodejs';

export async function POST(req: Request) {
  try {
    if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') {
      throw new ErroServico(400, 'Diagnóstico inválido.');
    }
    const corpo = await req.json();
    return Response.json(await registrarDiagnosticoTurnoReal(req.headers.get('authorization') ?? undefined, corpo), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (erro) {
    if (erro instanceof ErroServico) return Response.json({ erro: erro.message }, { status: erro.status, headers: { 'Cache-Control': 'no-store' } });
    console.warn('[diagnostico-turno] indisponivel', { errorName: erro instanceof Error ? erro.name.slice(0, 80) : typeof erro });
    return Response.json({ erro: 'Diagnóstico temporariamente indisponível.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
