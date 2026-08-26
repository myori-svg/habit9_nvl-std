import { type NextRequest, NextResponse } from 'next/server';
import { exportDqPpt, exportGrammarPpt } from '@/lib/pptx/exportPpt';

// pptx(zip 컨테이너)를 파일시스템에서 읽고 jszip으로 조립하므로 Node 런타임 필요
// (Edge 런타임은 fs 접근 불가).
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const { type, text, filename } = await req.json();
    if (type !== 'dq' && type !== 'grammar') {
      return NextResponse.json(
        { error: "type은 'dq' 또는 'grammar'여야 합니다" },
        { status: 400 }
      );
    }
    if (!text || typeof text !== 'string') {
      return NextResponse.json({ error: 'text가 필요합니다' }, { status: 400 });
    }

    const buffer =
      type === 'dq' ? await exportDqPpt(text) : await exportGrammarPpt(text);

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'Content-Disposition': `attachment; filename="${filename ?? `${type}-export.pptx`}"`,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
