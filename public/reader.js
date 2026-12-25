const params = new URLSearchParams(location.search);
const edition = params.get('edition');
const bookId = Number(params.get('book'));
const editions = new Set(['onegin', 'anna-karenina', 'crime-and-punishment', 'war-and-peace', 'dead-souls']);
const $ = selector => document.querySelector(selector);
const status = $('#readerStatus');

async function openEdition() {
  const validId = Number.isSafeInteger(bookId) && bookId > 0;
  if (!editions.has(edition) && !validId) throw new Error('Издание не найдено.');
  const url = editions.has(edition) ? '/books/' + edition + '.epub' : '/api/books/' + bookId + '/file';
  $('#back').href = validId ? '/library?book=' + bookId : '/library';
  $('#download').href = url;
  const [response, account, catalog] = await Promise.all([
    fetch(url),
    fetch('/api/me').then(result => result.json()).catch(() => ({})),
    fetch('/api/books').then(result => result.json()).catch(() => ({}))
  ]);
  if (!response.ok) throw new Error('Не удалось загрузить книгу.');

  const record = catalog.books?.find(book => book.id === bookId);
  function rememberOpenedBook(){
    if(!record)return;
    if(account.user)fetch('/api/books/'+bookId+'/reading',{method:'POST',keepalive:true}).catch(()=>{});
    else localStorage.setItem('pereplet-last-read:guest',String(bookId));
  }
  window.addEventListener('pageshow',event=>{if(event.persisted)rememberOpenedBook();});
  const title = record?.title ?? 'Чтение';
  $('#readerTitle').textContent = title;
  document.title = title + ' — Переплёт';
  const key = 'pereplet-reader:' + (account.user?.id ?? 'guest') + ':' + (edition || bookId);
  const previous = $('#prev');
  const next = $('#next');
  const editor = $('#editor');
  const textFile = response.headers.get('Content-Type')?.startsWith('text/plain');
  let activeSection = 0;
  let rendition;
  let textChunks;
  let pageTotal=0;
  let currentCfi;
  let jumpToPage;
  let progressTimer;
  let writeProgress = Promise.resolve();
  let currentProgress = record?.progress ?? 0;
  let visitedPosition = false;
  let pageMotion;

  async function turnPage(display, direction) {
    visitedPosition = true;
    try {
      await display();
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      pageMotion?.cancel();
      pageMotion = $('#pages').animate(
        [{opacity:.65,transform:'translateX('+direction*10+'px)'},{opacity:1,transform:'translateX(0)'}],
        {duration:180,easing:'ease-out'}
      );
    } catch {
      status.textContent='Не удалось открыть страницу.';
    }
  }

  function reportProgress(percent) {
    status.textContent = percent + '%';
    if (!visitedPosition || !account.user || !record) return;
    clearTimeout(progressTimer);
    progressTimer = setTimeout(() => {
      if (currentProgress === percent && record.reading_status !== 'planned') return;
      writeProgress = writeProgress.then(async () => {
        const saved = await fetch('/api/books/' + bookId + '/reading', {
          method: 'PATCH',
          headers: {'Content-Type':'application/json'},
          body: JSON.stringify({status:percent === 100 ? 'finished' : 'reading', progress:percent})
        });
        if (saved.ok) {
          currentProgress = percent;
          record.reading_status = percent === 100 ? 'finished' : 'reading';
        }
      }).catch(() => {});
    }, 350);
  }

  function showTextPage(index) {
    activeSection = Math.max(0, Math.min(textChunks.length - 1, index));
    const text = localStorage.getItem(key + ':edit:' + activeSection) ?? textChunks[activeSection];
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    $('#pages').replaceChildren(paragraph);
    $('#pages').scrollTop = 0;
    previous.disabled = activeSection === 0;
    next.disabled = activeSection === textChunks.length - 1;
    localStorage.setItem(key, String(activeSection));
    $('#pageNumber').value=activeSection+1;
    reportProgress(Math.round(activeSection / Math.max(1, textChunks.length - 1) * 100));
    applyStyle();
  }

  const size = $('#size');
  const warm = $('#warm');
  const editorSize = $('#editSize');
  let draft;
  let draftStart;
  let formatting = {font:'PT Serif', ink:'#302921', size:21};
  try { formatting = {...formatting,...JSON.parse(localStorage.getItem(key + ':format') ?? '{}')}; } catch {}
  for (let value=14;value<=36;value++) editorSize.add(new Option(value + ' px', value));
  size.value = formatting.size;
  $('#font').value = formatting.font;
  $('#ink').value = formatting.ink;
  editorSize.value = size.value;

  function applyStyle() {
    let appearance = formatting;
    try {
      appearance = {...appearance,...JSON.parse(localStorage.getItem(key + ':format:' + activeSection) ?? '{}')};
    } catch {}
    const font = appearance.font === 'Arial' ? 'Arial, sans-serif' : appearance.font === 'Georgia' ? 'Georgia, serif' : '"PT Serif", Georgia, serif';
    const scale = Number(size.value) === formatting.size ? appearance.size : Number(size.value);
    const color = /^#[0-9a-f]{6}$/i.test(appearance.ink) ? appearance.ink : '#302921';
    const warmth = Number(warm.value) / 100;
    const bg = `rgb(255, ${Math.round(255-19*warmth)}, ${Math.round(255-55*warmth)})`;
    document.body.style.setProperty('--reading-size',scale + 'px');
    document.body.style.setProperty('--reading-ink',color);
    document.body.style.setProperty('--reading-font',font);
    document.body.style.setProperty('--reading-paper',bg);
    $('#sizeValue').textContent = size.value + ' px';
    $('#warmValue').textContent = warm.value + '%';
    rendition?.themes.default({
      'html, body':{'background':bg + ' !important'},
      'body':{'font-family':font + ' !important','font-size':scale + 'px !important','line-height':'1.5','color':color + ' !important'},
      'p':{'font-family':'inherit !important','font-size':'inherit !important','color':'inherit !important'}
    });
    for(const contents of rendition?.getContents()??[]){
      contents.document.documentElement.style.setProperty('background',bg,'important');
      contents.document.body.style.setProperty('background',bg,'important');
    }
  }

  size.oninput = applyStyle;
  warm.oninput = applyStyle;

  function setFull(enabled) {
    document.body.classList.toggle('full',enabled);
    applyStyle();
    rendition?.resize();
  }
  $('#full').onclick = () => {
    setFull(true);
    document.documentElement.requestFullscreen?.().catch(() => {});
  };
  $('#exitFull').onclick = () => {
    setFull(false);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setFull(false); });
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && document.body.classList.contains('full')) setFull(false); });

  function editing(enabled) {
    editor.classList.toggle('hidden',!enabled);
    $('#pages').classList.toggle('hidden',enabled);
    $('#settings').classList.toggle('hidden',enabled);
    $('#formatting').classList.toggle('hidden',!enabled);
    $('#save').classList.toggle('hidden',!enabled);
    $('#full').classList.toggle('hidden',enabled);
    $('#edit').classList.toggle('hidden',enabled);
    $('.reader-pagination').classList.toggle('editing',enabled);
  }

  $('#edit').onclick = () => {
    draft = activeSection;
    draftStart = localStorage.getItem(key);
    const original = textFile ? $('#pages').innerText : rendition.getContents()[0]?.document.body.innerText;
    editor.value = localStorage.getItem(key + ':edit:' + draft) ?? original ?? '';
    editorSize.value = size.value;
    editing(true);
    editor.focus();
  };
  $('#cancel').onclick = () => { editing(false); rendition?.resize(); };
  $('#save').onclick = async () => {
    try {
      localStorage.setItem(key + ':edit:' + draft,editor.value);
      const style = {font:$('#font').value, ink:$('#ink').value, size:Number(editorSize.value)};
      if ($('#allText').checked) {
        formatting = style;
        localStorage.setItem(key + ':format',JSON.stringify(style));
        localStorage.removeItem(key + ':format:' + draft);
      } else {
        localStorage.setItem(key + ':format:' + draft,JSON.stringify(style));
      }
      size.value = formatting.size;
      editing(false);
      if (textFile)showTextPage(draft);
      else {
        rendition.clear();
        await rendition.display(draftStart ?? draft).catch(() => rendition.display(draft));
      }
      applyStyle();
    } catch { status.textContent='Не удалось сохранить правки.'; }
  };

  if (textFile) {
    const source = await response.text();
    textChunks = source.match(/[\s\S]{1,2800}(?:\s|$)|[\s\S]{2800}/g) ?? [source];
    pageTotal=textChunks.length;
    jumpToPage=number=>showTextPage(number-1);
    showTextPage(Number(localStorage.getItem(key)) || 0);
    rememberOpenedBook();
    previous.onclick = () => turnPage(() => showTextPage(activeSection-1),-1);
    next.onclick = () => turnPage(() => showTextPage(activeSection+1),1);
  } else {
    const book = ePub(await response.arrayBuffer());
    rendition = book.renderTo('pages', {width:'100%', height:'100%', spread:'none'});
    rendition.hooks.content.register(contents => {
      const replacement = localStorage.getItem(key + ':edit:' + contents.sectionIndex);
      if (replacement !== null) {
        const body = contents.document.body;
        body.replaceChildren(...replacement.split(/\n\s*\n/).map(line => {
          const paragraph = contents.document.createElement('p');
          paragraph.style.whiteSpace='pre-wrap';
          paragraph.textContent=line;
          return paragraph;
        }));
      }
    });
    rendition.on('relocated', ({start,atStart,atEnd}) => {
      activeSection = start.index;
      currentCfi=start.cfi;
      localStorage.setItem(key,start.cfi);
      if(pageTotal)$('#pageNumber').value=Math.min(pageTotal,Math.max(1,book.locations.locationFromCfi(start.cfi)+1));
      previous.disabled=atStart;
      next.disabled=atEnd;
      const pages=start.displayed;
      const fraction=pages?.total ? (pages.page-1)/pages.total : 0;
      const percent=atEnd ? 100 : Math.min(99,Math.floor((start.index+fraction)/book.spine.length*100));
      reportProgress(percent);
    });
    const saved=localStorage.getItem(key);
    await rendition.display(saved || undefined).catch(() => rendition.display());
    rememberOpenedBook();
    previous.onclick=()=>turnPage(()=>rendition.prev(),-1);
    next.onclick=()=>turnPage(()=>rendition.next(),1);
    const {toc}=await book.loaded.navigation;
    const chapters=$('#chapters');
    function addChapters(entries,depth=0){
      for(const entry of entries){
        chapters.add(new Option('— '.repeat(depth)+entry.label.trim(),entry.href));
        addChapters(entry.subitems??[],depth+1);
      }
    }
    if(toc.length){
      chapters.add(new Option('Оглавление',''));
      addChapters(toc);
      chapters.hidden=false;
      chapters.onchange=()=>{if(chapters.value)turnPage(()=>rendition.display(chapters.value),1);};
    }
    $('#pageCount').textContent='Подготавливаем номера страниц…';
    await book.locations.generate(1400);
    pageTotal=book.locations.length();
    jumpToPage=number=>rendition.display(book.locations.cfiFromLocation(number-1));
    if(currentCfi&&pageTotal)$('#pageNumber').value=Math.min(pageTotal,Math.max(1,book.locations.locationFromCfi(currentCfi)+1));
  }
  if(pageTotal){
    const input=$('#pageNumber');
    input.max=pageTotal;
    input.disabled=false;
    $('#goPage').disabled=false;
    $('#pageCount').textContent='Страницы: 1–'+pageTotal;
    $('#pageJump').onsubmit=async event=>{
      event.preventDefault();
      const number=input.valueAsNumber;
      if(!Number.isInteger(number)||number<1||number>pageTotal)return;
      await turnPage(()=>jumpToPage(number),1);
    };
  }
  applyStyle();
  $('#edit').disabled=false;
}

openEdition().catch(error => { console.error(error); status.textContent='Книга не открылась. Попробуйте скачать файл.'; });
