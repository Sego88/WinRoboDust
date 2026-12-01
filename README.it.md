# WinRoboDust

🇬🇧 [English version](README.md)

Un robottino che riordina la **Scrivania** e i **Download** di Windows, con un'**IA locale** (Ollama) che funziona anche **offline**.

> Basato su [RoboDust](https://github.com/muhraufan/robodust) di **Muhammad Raufan Yusup** (licenza MIT). L'idea, il robottino e la "stanza" da pulire sono sua.
> Questa versione è riscritta per Windows (Electron) e aggiunge le funzioni elencate sotto.

## Cosa aggiunge rispetto all'originale

- **IA locale**: raggruppa i file per *argomento* (es. «Bollette», «Viaggio Lisbona», «Curriculum»), non solo per tipo. Usa Ollama sul tuo PC: al modello arrivano **solo i nomi dei file**, niente esce dal computer.
- **Piano da confermare**: il robot prima mostra cosa farebbe; puoi rinominare le cartelle e togliere la spunta ai singoli file. Senza conferma non cambia nulla.
- **Annulla**: ogni pulizia finisce in Cronologia e si può annullare.
- **Sacchetto**: doppioni (stesso contenuto, SHA‑1), collegamenti rotti e installer vecchi vanno in un sacchetto che li tiene 30 giorni, poi nel Cestino di Windows (da cui si recuperano ancora). Non cancella mai niente.
- **Sicurezza**: non tocca file modificati negli ultimi 10 minuti, documenti aperti in Office, progetti git, file solo‑OneDrive non scaricati. Si può escludere qualsiasi cosa per nome: in `%LOCALAPPDATA%\RoboDust\impostazioni.json` aggiungi ad esempio `"excludeNames": ["Lavoro", "Privato"]`; file, collegamenti, cartelle e foto che contengono quei nomi (senza badare alle maiuscole) non vengono mai toccati.
- **Catalogo foto con IA**: dal pulsante «📷 Foto» si apre un catalogo (solo indice, non sposta né copia niente). Con «✨ Organizza con IA» un modello con la vista di Ollama (es. `ollama pull qwen3.5`) guarda un'anteprima di 512 px di ogni foto e assegna argomento, descrizione, tag, numero di persone e interno/esterno. Poi si filtra e si cerca per contenuto («spiaggia», «torta», «cane»…). Le immagini restano sul PC (127.0.0.1). I file OneDrive «solo nel cloud» non vengono mai aperti. Le etichette stanno in `%LOCALAPPDATA%\RoboDust\foto-ia.json`. Si può mettere in pausa: alla ripresa continua da dove si era fermato.
- **Grafica in stile iOS**: pannelli in vetro sfocato, pulsanti a pillola lucidi, modalità scura.
- **Icone vere di Windows** e una stanza **Prova (finta)** per vedere il robot senza toccare file veri.

## Avvio

```
npm install
npm start
```

### Creare l'exe

```
npm run dist
```

In `dist\` trovi `WinRoboDust-Setup-1.0.0.exe` (installatore) e `WinRoboDust-1.0.0-portable.exe` (non serve installarlo). L'exe non è firmato, quindi Windows SmartScreen può mostrare «PC protetto da Windows»: clicca «Ulteriori informazioni» e poi «Esegui comunque».

### Configura l'IA

Al primo avvio (cioè anche alla fine dell'installazione) si apre la finestra **«Configura l'IA locale»**, che:

- legge com'è fatto il PC: RAM, scheda video e relativa memoria, processore, spazio libero;
- controlla se [Ollama](https://ollama.com) è installato e quali modelli ci sono già, segnando quelli che «vedono» le foto;
- consiglia la taglia di `qwen3.5` adatta (9b, 4b, 2b o 0.8b) e la scarica con la barra di avanzamento. Se serve, scarica prima anche l'installatore di Ollama.

Si riapre quando vuoi dall'icona vicino all'orologio, alla voce «🧠 Configura IA…», oppure avviando con `--setup`. Senza IA il robot usa le regole semplici, per tipo di file.

I dati dell'app (cronologia, sacchetto, impostazioni) stanno in `%LOCALAPPDATA%\RoboDust`.
I file riordinati vanno in `<stanza>\Riordinati\<cartella>`.

## Test

```
npm test
```
