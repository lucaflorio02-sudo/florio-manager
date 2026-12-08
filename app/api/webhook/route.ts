import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { GoogleGenAI } from '@google/genai';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });

// 1. Verifica Webhook Meta (GET)
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  if (mode === 'subscribe' && token === process.env.META_VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }
  return new NextResponse('Forbidden', { status: 403 });
}

// 2. Ricezione Messaggi WhatsApp (POST)
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const entry = body.entry?.[0]?.changes?.[0]?.value;
    const message = entry?.messages?.[0];
    if (!message) return NextResponse.json({ status: 'ignored' });

    const waMessageId = message.id;
    const fromPhone = message.from; // es. 393331234567
    const msgType = message.type;

    // Evita duplicati
    const { data: existingMsg } = await supabase
      .from('messaggi_ordine')
      .select('id')
      .eq('wa_message_id', waMessageId)
      .single();
    if (existingMsg) return NextResponse.json({ status: 'duplicate' });

    // Assicura cliente in rubrica
    const { data: cliente } = await supabase
      .from('clienti')
      .select('*')
      .eq('telefono', fromPhone)
      .single();

    if (!cliente) {
      await supabase.from('clienti').insert({
        telefono: fromPhone,
        nome_rubrica: `NUOVO CLIENTE (+${fromPhone})`
      });
    }

    // Raggruppa messaggi consecutivi entro 5 minuti
    const fiveMinsAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    let { data: ordine } = await supabase
      .from('ordini')
      .select('*')
      .eq('cliente_telefono', fromPhone)
      .in('stato', ['Nuovo ordine', 'Da verificare'])
      .gte('ultimo_messaggio_at', fiveMinsAgo)
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    let isNewOrder = false;
    if (!ordine) {
      isNewOrder = true;
      const { data: nuovoOrdine } = await supabase
        .from('ordini')
        .insert({
          cliente_telefono: fromPhone,
          stato: msgType === 'audio' ? 'Da verificare' : 'Nuovo ordine',
          indirizzo_consegna: cliente?.indirizzo || '',
          conferma_inviata: true
        })
        .select()
        .single();
      ordine = nuovoOrdine;
    } else {
      await supabase
        .from('ordini')
        .update({
          ultimo_messaggio_at: new Date().toISOString(),
          stato: msgType === 'audio' ? 'Da verificare' : ordine.stato
        })
        .eq('id', ordine.id);
    }

    // Gestione VOCALE (NESSUNA trascrizione, salva audio originale)
    if (msgType === 'audio') {
      const mediaId = message.audio.id;
      const mediaInfoRes = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
        headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` }
      });
      const mediaInfo = await mediaInfoRes.json();

      const audioRes = await fetch(mediaInfo.url, {
        headers: { Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}` }
      });
      const audioBuffer = await audioRes.arrayBuffer();
      const fileName = `${ordine.id}/${waMessageId}.ogg`;

      await supabase.storage.from('vocali').upload(fileName, audioBuffer, {
        contentType: 'audio/ogg'
      });

      const { data: publicUrlData } = supabase.storage.from('vocali').getPublicUrl(fileName);

      await supabase.from('messaggi_ordine').insert({
        ordine_id: ordine.id,
        wa_message_id: waMessageId,
        tipo: 'audio',
        audio_url: publicUrlData.publicUrl
      });
    }

    // Gestione TESTO (Salva originale + Estrazione prudente prodotti)
    if (msgType === 'text') {
      const testoOriginale = message.text.body;

      await supabase.from('messaggi_ordine').insert({
        ordine_id: ordine.id,
        wa_message_id: waMessageId,
        tipo: 'text',
        testo_originale: testoOriginale
      });

      // Estrazione prodotti con Gemini senza inventare varianti
      const prompt = `Estrai i prodotti dalla richiesta spesa per il supermercato "La Baia del Buongustaio Florio".
REGOLE FERREE:
1. NON inventare mai quantità, marche o varianti.
2. Se il cliente scrive un termine generico o ambiguo (es. "latte" senza dire intero/parzialmente scremato/senza lattosio, oppure "quello senza lattosio" senza dire cos'è), imposta "stato": "da_chiarire". Altrimenti imposta "stato": "da_preparare".
3. Rispondi SOLO con un array JSON valido con chiavi: nome, quantita, unita, marca_variante, note, stato.

Messaggio cliente: "${testoOriginale}"`;

      const aiRes = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: { responseMimeType: 'application/json' }
      });

      const prodotti = JSON.parse(aiRes.text || '[]');
      if (Array.isArray(prodotti) && prodotti.length > 0) {
        const rows = prodotti.map((p: any) => ({
          ordine_id: ordine.id,
          nome: p.nome || 'Prodotto non specificato',
          quantita: String(p.quantita || '1'),
          unita: p.unita || '',
          marca_variante: p.marca_variante || '',
          note: p.note || '',
          stato: p.stato === 'da_chiarire' ? 'da_chiarire' : 'da_preparare'
        }));
        await supabase.from('prodotti_ordine').insert(rows);

        if (rows.some((r: any) => r.stato === 'da_chiarire')) {
          await supabase.from('ordini').update({ stato: 'Da verificare' }).eq('id', ordine.id);
        }
      }
    }

    // Invio UNICA conferma automatica di ricezione
    if (isNewOrder) {
      await fetch(
        `https://graph.facebook.com/v21.0/${process.env.META_PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${process.env.META_ACCESS_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: fromPhone,
            type: 'text',
            text: { body: 'Ok, abbiamo ricevuto la tua richiesta.' }
          })
        }
      );
    }

    return NextResponse.json({ status: 'ok' });
  } catch (err) {
    console.error('Webhook error:', err);
    return NextResponse.json({ status: 'error' }, { status: 500 });
  }
}
