'use client';
import React, { useEffect, useState } from 'react';
import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
);

// PIN di accesso per i 3 responsabili (modificabili dalle variabili d'ambiente)
const VALID_PINS = (process.env.NEXT_PUBLIC_FAMILY_PINS || '1603,2906,1412').split(',');

export default function FlorioManagerApp() {
  const [authorized, setAuthorized] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [ordini, setOrdini] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [newItemText, setNewItemText] = useState('');
  const [newClientName, setNewClientName] = useState('');

  useEffect(() => {
    if (localStorage.getItem('florio_pin_ok') === 'true') {
      setAuthorized(true);
    }
  }, []);

  const fetchOrdini = async () => {
    const { data } = await supabase
      .from('ordini')
      .select(`
        *,
        clienti (telefono, nome_rubrica, indirizzo),
        messaggi_ordine (*),
        prodotti_ordine (*)
      `)
      .order('created_at', { ascending: false });
    if (data) {
      setOrdini(data);
      if (!selectedId && data.length > 0) setSelectedId(data[0].id);
    }
  };

  useEffect(() => {
    if (!authorized) return;
    fetchOrdini();

    const channel = supabase
      .channel('florio-live')
      .on('postgres_changes', { event: '*', schema: 'public' }, () => fetchOrdini())
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authorized]);

  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (VALID_PINS.includes(pinInput.trim())) {
      localStorage.setItem('florio_pin_ok', 'true');
      setAuthorized(true);
    } else {
      alert('PIN non valido. Accesso riservato.');
    }
  };

  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#0f3d26] flex items-center justify-center p-4">
        <form onSubmit={handleLogin} className="bg-white rounded-2xl p-8 max-w-sm w-full shadow-2xl text-center">
          <h1 className="text-2xl font-bold text-[#0f3d26]">FLORIO MANAGER</h1>
          <p className="text-sm text-gray-500 mt-1 mb-6">La Baia del Buongustaio Florio</p>
          <input
            type="password"
            inputMode="numeric"
            placeholder="Inserisci PIN familiare"
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            className="w-full text-center text-2xl tracking-widest border-2 border-gray-200 rounded-xl p-3 mb-4 focus:border-[#0f3d26] outline-none"
          />
          <button className="w-full bg-[#0f3d26] text-white font-semibold py-3 rounded-xl text-lg">
            Entra in Negozio
          </button>
        </form>
      </div>
    );
  }

  const current = ordini.find((o) => o.id === selectedId);

  const toggleProduct = async (prod: any) => {
    const nextState = prod.stato === 'preparato' ? 'da_preparare' : 'preparato';
    await supabase.from('prodotti_ordine').update({ stato: nextState }).eq('id', prod.id);
    fetchOrdini();
  };

  const setProductStatus = async (id: string, stato: string) => {
    await supabase.from('prodotti_ordine').update({ stato }).eq('id', id);
    fetchOrdini();
  };

  const addManualProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemText.trim() || !current) return;
    await supabase.from('prodotti_ordine').insert({
      ordine_id: current.id,
      nome: newItemText.trim(),
      quantita: '',
      stato: 'da_preparare'
    });
    setNewItemText('');
    fetchOrdini();
  };

  const saveClientName = async () => {
    if (!newClientName.trim() || !current) return;
    await supabase
      .from('clienti')
      .update({ nome_rubrica: newClientName.trim() })
      .eq('telefono', current.cliente_telefono);
    setNewClientName('');
    fetchOrdini();
  };

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="bg-[#0f3d26] text-white px-6 py-4 flex justify-between items-center">
        <div>
          <h1 className="text-xl font-bold">FLORIO MANAGER</h1>
          <p className="text-xs text-emerald-200">La Baia del Buongustaio • Sincronizzazione Live</p>
        </div>
        <span className="text-xs bg-emerald-800 px-3 py-1 rounded-full">
          {ordini.filter((o) => o.stato !== 'Consegnato').length} ordini attivi
        </span>
      </header>

      <div className="max-w-6xl mx-auto p-4 grid grid-cols-1 md:grid-cols-3 gap-6">
        {/* Elenco Ordini */}
        <div className="space-y-2">
          {ordini.map((o) => (
            <button
              key={o.id}
              onClick={() => setSelectedId(o.id)}
              className={`w-full text-left p-4 rounded-xl border transition ${
                selectedId === o.id ? 'bg-emerald-50 border-[#0f3d26]' : 'bg-white border-gray-200'
              }`}
            >
              <div className="flex justify-between items-center">
                <span className="font-bold text-base">{o.clienti?.nome_rubrica}</span>
                <span className="text-xs px-2 py-0.5 rounded bg-gray-100 font-medium">{o.stato}</span>
              </div>
              <p className="text-xs text-gray-500 mt-1">
                {new Date(o.created_at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}
              </p>
            </button>
          ))}
        </div>

        {/* Scheda Dettaglio: Sopra Originale, Sotto Lista */}
        {current && (
          <div className="md:col-span-2 space-y-4">
            <div className="bg-white p-5 rounded-2xl border border-gray-200">
              <div className="flex flex-wrap justify-between items-center gap-2 mb-3">
                <h2 className="text-xl font-bold text-[#0f3d26]">{current.clienti?.nome_rubrica}</h2>
                <select
                  value={current.stato}
                  onChange={async (e) => {
                    await supabase.from('ordini').update({ stato: e.target.value }).eq('id', current.id);
                    fetchOrdini();
                  }}
                  className="border rounded-lg px-3 py-1.5 text-sm font-medium"
                >
                  {['Nuovo ordine', 'Da verificare', 'In preparazione', 'In attesa di prodotti', 'Pronto', 'In consegna', 'Consegnato'].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>

              {current.clienti?.nome_rubrica?.startsWith('NUOVO CLIENTE') && (
                <div className="flex gap-2 mb-4 bg-amber-50 p-3 rounded-xl">
                  <input
                    placeholder="Salva nome in rubrica (es. Zia Maria)..."
                    value={newClientName}
                    onChange={(e) => setNewClientName(e.target.value)}
                    className="flex-1 border rounded-lg px-3 py-1.5 text-sm"
                  />
                  <button onClick={saveClientName} className="bg-[#0f3d26] text-white px-4 py-1.5 rounded-lg text-sm font-semibold">
                    Salva Nome
                  </button>
                </div>
              )}

              {/* PRIMA SEZIONE: MESSAGGIO ORIGINALE WHATSAPP */}
              <div className="bg-gray-100 p-4 rounded-xl border border-gray-200">
                <p className="text-xs font-bold uppercase tracking-wider text-gray-500 mb-2">
                  Messaggio Originale WhatsApp (Intoccabile)
                </p>
                {current.messaggi_ordine?.map((m: any) => (
                  <div key={m.id} className="mb-2 last:mb-0">
                    {m.tipo === 'text' && (
                      <p className="text-base text-gray-900 whitespace-pre-wrap">"{m.testo_originale}"</p>
                    )}
                    {m.tipo === 'audio' && (
                      <div className="bg-white p-3 rounded-lg border">
                        <p className="text-xs font-semibold text-amber-700 mb-1">
                          VOCALE WHATSAPP (NON TRASCRITTO)
                        </p>
                        <audio controls src={m.audio_url} className="w-full h-10" />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {/* SECONDA SEZIONE: LISTA DELLA SPESA */}
            <div className="bg-white p-5 rounded-2xl border border-gray-200">
              <div className="flex justify-between items-center mb-4">
                <h3 className="font-bold text-lg">LISTA DELLA SPESA</h3>
                <span className="text-sm font-semibold text-[#0f3d26]">
                  {current.prodotti_ordine?.filter((p: any) => p.stato === 'preparato').length || 0} / {current.prodotti_ordine?.length || 0} preparati
                </span>
              </div>

              {current.prodotti_ordine?.length === 0 && (
                <p className="text-sm text-amber-700 bg-amber-50 p-3 rounded-xl mb-4 font-medium">
                  [ DA COMPILARE DOPO AVER ASCOLTATO IL VOCALE ]
                </p>
              )}

              <div className="space-y-2 mb-4">
                {current.prodotti_ordine?.map((p: any) => (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between p-3 rounded-xl border ${
                      p.stato === 'preparato'
                        ? 'bg-emerald-50 border-emerald-200'
                        : p.stato === 'non_disponibile'
                        ? 'bg-red-50 border-red-300'
                        : p.stato === 'da_chiarire'
                        ? 'bg-amber-50 border-amber-300'
                        : 'bg-white border-gray-200'
                    }`}
                  >
                    <label className="flex items-center gap-3 cursor-pointer flex-1">
                      <input
                        type="checkbox"
                        checked={p.stato === 'preparato'}
                        onChange={() => toggleProduct(p)}
                        className="w-6 h-6 accent-[#0f3d26]"
                      />
                      <span className={`text-base font-medium ${p.stato === 'preparato' ? 'line-through text-gray-500' : ''}`}>
                        {p.quantita} {p.unita} {p.nome} {p.marca_variante}
                        {p.stato === 'non_disponibile' && <strong className="text-red-700 ml-2">– NON DISPONIBILE</strong>}
                        {p.stato === 'da_chiarire' && <strong className="text-amber-700 ml-2">– DA CHIARIRE</strong>}
                      </span>
                    </label>
                    <div className="flex gap-1">
                      <button
                        onClick={() => setProductStatus(p.id, 'non_disponibile')}
                        className="text-xs px-2 py-1 rounded bg-red-100 text-red-800 font-semibold"
                      >
                        Manca
                      </button>
                      <button
                        onClick={() => setProductStatus(p.id, 'da_chiarire')}
                        className="text-xs px-2 py-1 rounded bg-amber-100 text-amber-800 font-semibold"
                      >
                        Chiarire
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Aggiunta rapida prodotto (utile dopo ascolto vocale) */}
              <form onSubmit={addManualProduct} className="flex gap-2">
                <input
                  value={newItemText}
                  onChange={(e) => setNewItemText(e.target.value)}
                  placeholder="Aggiungi prodotto (es. 2 litri latte intero)..."
                  className="flex-1 border rounded-xl px-4 py-2.5 text-sm"
                />
                <button className="bg-[#0f3d26] text-white px-5 py-2.5 rounded-xl font-semibold text-sm">
                  + Aggiungi
                </button>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
