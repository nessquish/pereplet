const state={user:null,books:[],status:'',authMode:'login',toastTimer:null};
const $=selector=>document.querySelector(selector);
const statusNames={planned:'Запланировано',reading:'Читаю',finished:'Прочитано'};

async function request(url,options={}){
  const response=await fetch(url,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})}});
  let data={};try{data=await response.json()}catch{}
  if(!response.ok)throw new Error(data.error||'Не удалось выполнить запрос');
  return data;
}
function escapeHtml(value){return String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))}
function showToast(message){const toast=$('#toast');toast.textContent=message;toast.classList.add('show');clearTimeout(state.toastTimer);state.toastTimer=setTimeout(()=>toast.classList.remove('show'),2600)}
function bookWord(n){const n10=n%10,n100=n%100;return n10===1&&n100!==11?'книга':n10>=2&&n10<=4&&(n100<12||n100>14)?'книги':'книг'}
function displayProfile(){
  const area=$('#profileArea');
  const topbar=$('#topbarActions');
  if(state.user){const name=escapeHtml(state.user.name);area.innerHTML=`<span class="profile-avatar">${escapeHtml(state.user.name.trim().charAt(0).toUpperCase())}</span><button type="button" class="profile-details profile-link"><span class="profile-name">${name}</span><span class="profile-caption">Мой профиль</span></button><button class="profile-action" id="logoutButton">Выйти</button>`;topbar.innerHTML=`<span class="topbar-greeting">${name}</span>`;$('#logoutButton').onclick=logout;$('#mobileProfile').textContent=escapeHtml(state.user.name.trim().charAt(0).toUpperCase())}
  else{area.innerHTML='<span class="profile-avatar">А</span><span class="profile-details"><span class="profile-name">Гость</span><span class="profile-caption">Моя библиотека</span></span><button class="profile-action" id="profileLogin">Войти</button>';topbar.innerHTML='<a class="topbar-login" href="/login">Войти</a><a class="topbar-register" href="/register">Регистрация</a>';$('#profileLogin').onclick=()=>{location.href='/login'};$('#mobileProfile').onclick=()=>{location.href='/login'}}
  if(state.user)showAvatar(area.querySelector('.profile-avatar'));
}
function showAvatar(element){
  if(!state.user?.hasAvatar)return;
  const image=document.createElement('img');
  image.src='/api/me/avatar?v='+Date.now();
  image.alt='';
  image.onload=()=>element.replaceChildren(image);
}
function renderCounts(){
  const count=status=>state.books.filter(book=>status?book.reading_status===status:true).length;
  $('#allCount').textContent=count('');$('#plannedCount').textContent=count('planned');$('#readingCount').textContent=count('reading');$('#finishedCount').textContent=count('finished');
}
function card(book,index){
  const id=Number(book.id),title=escapeHtml(book.title),author=escapeHtml(book.author),status=book.reading_status||'planned',color=escapeHtml(book.color),description=escapeHtml(book.description||'');
  const titleClass=book.title.length>18?'long':'';
  return `<article class="book-card" data-id="${id}"><div class="book-cover" style="--cover:${color}" aria-label="Обложка: ${title}">${book.canManage?`<span class="book-actions"><button data-edit="${id}" aria-label="Редактировать">✎</button><button data-delete="${id}" aria-label="Удалить">×</button></span>`:''}<span class="cover-author">${author}</span><span class="cover-title ${titleClass}">${title}</span></div><div class="book-info"><h2 class="book-title" title="${title}">${title}</h2><p class="book-byline">${author}</p><button class="status-pill ${status}" data-reading="${id}" title="Нажмите, чтобы изменить статус">${statusNames[status]||statusNames.planned}</button><span class="book-description hidden">${description}</span></div></article>`;
}
function renderBooks(){
  const shown=state.status?state.books.filter(book=>book.reading_status===state.status):state.books;
  $('#bookGrid').innerHTML=shown.map(book=>card(book).replace('</article>', `<button type="button" class="book-profile-trigger" data-profile="${Number(book.id)}" aria-label="Открыть профиль книги «${escapeHtml(book.title)}»"></button></article>`)).join('');
  $('#bookGrid').querySelectorAll('[data-profile]').forEach(button=>{
    button.onclick=()=>openBookProfile(Number(button.dataset.profile));
  });
  $('#bookGrid').classList.toggle('hidden',shown.length===0);$('#emptyState').classList.toggle('hidden',shown.length>0);
  $('#bookTotal').textContent=`${shown.length} ${bookWord(shown.length)}`;
  $('#continueCard').classList.toggle('hidden',state.status==='planned'||state.status==='finished');
  document.querySelectorAll('.library-link').forEach(button=>button.classList.toggle('active',button.dataset.status===state.status));
  const reading=mostRecentBook();
  if(reading){$('#continueTitle').textContent=reading.title;$('#progressLabel').textContent=`${reading.progress||0}%`;$('#progressFill').style.width=`${reading.progress||0}%`;$('#continueCover').style.background=reading.color;$('#continueCover').innerHTML=`<span>${escapeHtml(reading.title).replace(/\s+/g,'<br>')}</span>`;$('#continueButton').dataset.id=String(reading.id)}
  else{$('#continueTitle').textContent='Выберите следующую книгу';$('#progressLabel').textContent='0%';$('#progressFill').style.width='0%';$('#continueButton').dataset.id=''}
  renderCounts();
  for(const book of shown){const cover=document.querySelector('[data-id="'+Number(book.id)+'"] .book-cover');if(cover)drawCover(cover,book);}
  document.querySelectorAll('[data-reading]').forEach(button=>button.onclick=()=>cycleStatus(Number(button.dataset.reading)));
  document.querySelectorAll('[data-delete]').forEach(button=>button.onclick=()=>deleteBook(Number(button.dataset.delete)));
  document.querySelectorAll('[data-edit]').forEach(button=>button.onclick=()=>editBook(Number(button.dataset.edit)));
}
function mostRecentBook(){
  const opened=state.books.filter(book=>book.last_opened_at&&bookReaderUrl(book));
  opened.sort((a,b)=>b.last_opened_at-a.last_opened_at);
  if(opened.length)return opened[0];
  if(!state.user){
    const lastId=Number(localStorage.getItem('pereplet-last-read:guest'));
    const last=state.books.find(book=>book.id===lastId&&bookReaderUrl(book));
    if(last)return last;
  }
  return state.books.find(book=>book.reading_status==='reading'&&bookReaderUrl(book));
}
async function loadBooks(){try{const data=await request('/api/books');state.books=data.books;renderBooks()}catch(error){showToast(error.message)}}

function openBookProfile(id){
  const book=state.books.find(item=>Number(item.id)===id);
  if(!book)return;
  showScreen('bookProfile','Библиотека / '+book.title);
  const readerUrl=bookReaderUrl(book);
  $('#profileRead').classList.toggle('hidden',!readerUrl);
  $('#profileRead').href=readerUrl||'#';
  $('#profileBookTitle').textContent=book.title;
  $('#profileBookAuthor').textContent=book.author;
  const badge=$('#profileBookStatus');
  badge.className='status-pill '+book.reading_status;
  badge.textContent=statusNames[book.reading_status]||statusNames.planned;
  $('#profileBookPercent').textContent=(book.progress??0)+'%';
  $('#profileBookDescription').textContent=book.description;
  $('#profileBookProgress').textContent=`Прогресс чтения: ${book.progress ?? 0}%`;
  $('#profileCoverAuthor').textContent=book.author;
  $('#profileCoverTitle').textContent=book.title;
  $('#profileBookCover').style.setProperty('--cover',book.color);
  drawCover($('#profileBookCover'),book);
  $('#profileProgressBar').value=book.progress ?? 0;
  for(const selector of ['.library-heading','#continueCard','#bookGrid','#emptyState']) $(selector).classList.add('hidden');
  $('.topbar-section').textContent='Библиотека / '+book.title;
  $('#bookProfile').classList.remove('hidden');
  const notes=$('#profileNotes');
  const noteKey='pereplet-note:'+state.user?.id+':'+id;
  notes.classList.toggle('hidden',!state.user);
  notes.elements.note.value=state.user?localStorage.getItem(noteKey)??'':'';
  notes.onsubmit=event=>{
    event.preventDefault();
    if(!state.user)return;
    localStorage.setItem(noteKey,notes.elements.note.value);
    showToast('Заметка сохранена');
  };
  $('#profileStatus').onclick=()=>chooseStatus(id);
  for(const [selector,action] of [['#profileEdit',editBook],['#profileDelete',deleteBook]]){
    $(selector).classList.toggle('hidden',!book.canManage);
    $(selector).onclick=()=>action(id);
  }
  if(new URLSearchParams(location.search).get('book')!==String(id)){
    history.pushState(null,'','/library?book='+id);
  }
}
function cycleStatus(id){chooseStatus(id)}
function chooseStatus(id){
  if(!state.user){openAuth('login');return}
  const book=state.books.find(item=>Number(item.id)===id);if(!book)return;
  const form=$('#statusForm');
  form.elements.status.value=book.reading_status;
  form.onsubmit=async event=>{
    event.preventDefault();
    const status=form.elements.status.value;
    const progress=status==='finished'?100:status==='planned'?0:book.reading_status==='finished'?0:book.progress??0;
    const button=form.querySelector('button[type=submit]');
    button.disabled=true;
    try{
      await request(`/api/books/${id}/reading`,{method:'PATCH',body:JSON.stringify({status,progress})});
      book.reading_status=status;
      book.progress=progress;
      $('#statusDialog').close();
      readLibraryRoute();
      showToast('Статус сохранён');
    }catch(error){showToast(error.message)}
    finally{button.disabled=false}
  };
  $('#statusDialog').showModal();
}
async function continueReading(){
  const currentBook=state.books.find(book=>Number(book.id)===Number($('#continueButton').dataset.id));
  const readerUrl=currentBook&&bookReaderUrl(currentBook);
  if(readerUrl){location.href=readerUrl;return}
  showToast(currentBook?'У этой книги нет файла для чтения':'Выберите книгу со статусом «Читаю»');
}
function bookReaderUrl(book){
  if(book.hasFile)return '/reader.html?book='+Number(book.id);
  if(book.owner_id!=null)return '';
  const editions={'Евгений Онегин':'onegin','Анна Каренина':'anna-karenina','Преступление и наказание':'crime-and-punishment','Война и мир':'war-and-peace','Мёртвые души':'dead-souls'};
  const slug=Object.hasOwn(editions,book.originalTitle??book.title)?editions[book.originalTitle??book.title]:null;
  return slug?`/reader.html?edition=${slug}&book=${Number(book.id)}`:'';
}
async function deleteBook(id){
  if(!confirm('Удалить книгу из вашей библиотеки?'))return;
  try{await request(`/api/books/${id}`,{method:'DELETE'});state.books=state.books.filter(book=>Number(book.id)!==id);if(new URLSearchParams(location.search).get('book')===String(id))history.replaceState(null,'','/library');readLibraryRoute();showToast('Книга удалена')}catch(error){showToast(error.message)}
}
function editBook(id){
  const book=state.books.find(item=>Number(item.id)===id);if(!book)return;
  state.editingBookId=id;$('#bookForm').reset();$('#bookError').textContent='';
  for(const key of ['title','author','year','genre','description','color'])$('#bookForm').elements[key].value=book[key];
  $('#bookModalTitle').textContent='Изменить книгу';$('#bookBackdrop').classList.remove('hidden');
}
function openAuth(mode){location.href=mode==='register'?'/register':'/login'}
function closeAuth(){$('#modalBackdrop').classList.add('hidden')}
function syncAuthMode(){const register=state.authMode==='register';$('#modalTitle').textContent=register?'Регистрация':'Вход';$('#modalSubtitle').textContent=register?'Создайте аккаунт, чтобы вести свою библиотеку.':'Вернитесь к своим книгам.';$('#nameField').classList.toggle('hidden',!register);$('#authForm [name=name]').required=register;$('#authForm [name=password]').autocomplete=register?'new-password':'current-password';$('#authSubmit').textContent=register?'Создать аккаунт':'Войти';$('#authSwitch').innerHTML=register?'Уже есть аккаунт? <button type="button" id="switchAuth">Войти</button>':'Нет аккаунта? <button type="button" id="switchAuth">Зарегистрироваться</button>';$('#switchAuth').onclick=()=>{state.authMode=register?'login':'register';syncAuthMode()}}
function closeBookModal(){$('#bookBackdrop').classList.add('hidden');state.editingBookId=null;$('#bookModalTitle').textContent='Новая книга'}
function openBookModal(){if(!state.user){openAuth('login');return}state.editingBookId=null;$('#bookForm').reset();$('#bookError').textContent='';$('#bookModalTitle').textContent='Новая книга';$('#bookBackdrop').classList.remove('hidden');$('#bookForm [name=year]').value=new Date().getFullYear();setTimeout(()=>$('#bookForm [name=title]').focus(),30)}
async function logout(){try{await request('/api/logout',{method:'POST'});location.href='/'}catch(error){showToast(error.message)}}

function showLibrary(){
  showScreen(null,'Библиотека');
  renderBooks();
}
function showScreen(id,title){
  for(const name of ['bookProfile','addScreen','accountScreen'])$('#'+name).classList.toggle('hidden',name!==id);
  for(const selector of ['.library-heading','#continueCard','#bookGrid','#emptyState'])$(selector).classList.toggle('hidden',!!id);
  $('.topbar-section').textContent=title;
}
function openAccount(){
  if(!state.user)return openAuth('login');
  showScreen('accountScreen','Профиль');
  $('#accountName').textContent=state.user.name;
  $('#accountAvatar').textContent=state.user.name[0].toUpperCase();
  showAvatar($('#accountAvatar'));
  $('#accountContact').textContent=state.user.email;
  const joined=state.user.created_at?.split(' ')[0];
  $('#accountSince').textContent=joined?new Intl.DateTimeFormat('ru-RU',{dateStyle:'long',timeZone:'UTC'}).format(new Date(joined)):'—';
  $('#accountForm').classList.add('hidden');
  $('#accountEdit').classList.remove('hidden');
  const form=$('#accountForm');
  form.reset();
  form.elements.name.value=state.user.name;
  form.elements.email.value=state.user.email;
  $('#accountError').textContent='';
  $('#accountStats').replaceChildren(...Object.entries(statusNames).map(([status,label])=>{
    const row=document.createElement('div');
    const name=document.createElement('dt');
    const count=document.createElement('dd');
    name.textContent=label;
    count.textContent=state.books.filter(book=>book.reading_status===status).length;
    row.append(name,count);
    return row;
  }));
}
function openAdd(){
  if(!state.user)return openAuth('login');
  showScreen('addScreen','Библиотека / Добавление книги');
  $('#addForm').elements.title.focus();
}
function readLibraryRoute(){
  const params=new URLSearchParams(location.search);
  if(params.has('profile'))return openAccount();
  if(params.has('add'))return openAdd();
  const id=Number(params.get('book'));
  if(state.books.some(book=>book.id===id))openBookProfile(id);else showLibrary();
}
window.addEventListener('popstate',readLibraryRoute);
window.addEventListener('pageshow',async event=>{
  if(!event.persisted)return;
  await loadBooks();
  readLibraryRoute();
});
document.querySelectorAll('.library-link').forEach(button=>button.onclick=()=>{
  state.status=button.dataset.status;
  if(location.search)history.pushState(null,'','/library');
  showLibrary();
});
function goToAdd(){
  if(!state.user)return openAuth('login');
  history.pushState(null,'','/library?add');
  openAdd();
}
$('#addBookButton').onclick=goToAdd;$('#emptyAdd').onclick=goToAdd;$('#continueButton').onclick=continueReading;
$('#statusCancel').onclick=()=>$('#statusDialog').close();
$('#accountEdit').onclick=()=>{
  $('#accountEdit').classList.add('hidden');
  $('#accountForm').classList.remove('hidden');
  $('#accountForm').elements.name.focus();
};
$('#accountCancel').onclick=openAccount;
$('#profileArea').addEventListener('click',event=>{
  if(!event.target.closest('.profile-details, .profile-avatar')||!state.user)return;
  history.pushState(null,'','/library?profile');
  openAccount();
});
$('#accountForm').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const {name,email,currentPassword,newPassword,confirmPassword,avatar}=Object.fromEntries(new FormData(form));
  const error=$('#accountError');
  error.textContent='';
  if(newPassword!==confirmPassword){error.textContent='Новые пароли не совпадают';return;}
  if(avatar.size>2*1024*1024){error.textContent='Размер аватара не должен превышать 2 МБ';return;}
  if((email.trim().toLowerCase()!==state.user.email||newPassword)&&!currentPassword){error.textContent='Введите текущий пароль';return;}
  const button=form.querySelector('button[type=submit]');
  button.disabled=true;
  try{
    const payload={name,email,currentPassword,newPassword};
    if(avatar.size)payload.avatar=await encodeFile(avatar);
    const data=await request('/api/me',{method:'PATCH',body:JSON.stringify(payload)});
    state.user=data.user;
    displayProfile();
    openAccount();
    showToast('Профиль сохранён');
  }catch(failure){error.textContent=failure.message}
  finally{button.disabled=false}
};
function encodeFile(file){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({base64:reader.result.split(',')[1],format:file.name.split('.').pop().toLowerCase()});
    reader.onerror=()=>reject(new Error('Не удалось прочитать файл'));
    reader.readAsDataURL(file);
  });
}
$('#addForm').onsubmit=async event=>{
  event.preventDefault();
  const form=event.currentTarget;
  const button=form.querySelector('button[type=submit]');
  $('#addError').textContent='';
  button.disabled=true;
  try{
    const values=Object.fromEntries(new FormData(form));
    for(const [key,limit] of [['file',12],['cover',3]]){
      const file=values[key];
      if(!file.size){delete values[key];continue}
      if(file.size>limit*1024*1024)throw new Error('Файл превышает лимит '+limit+' МБ');
      values[key]=await encodeFile(file);
    }
    const {book}=await request('/api/books',{method:'POST',body:JSON.stringify(values)});
    state.books.unshift(book);
    form.reset();
    openBookProfile(book.id);
  }catch(error){$('#addError').textContent=error.message}
  finally{button.disabled=false}
};
function drawCover(element,book){
  element.querySelector('.uploaded-cover')?.remove();
  if(!book.hasCover)return;
  const image=document.createElement('img');
  image.className='uploaded-cover';
  image.alt='';
  image.src='/api/books/'+Number(book.id)+'/cover';
  element.prepend(image);
}
$('#authForm').onsubmit=async event=>{event.preventDefault();$('#authError').textContent='';const values=Object.fromEntries(new FormData(event.currentTarget));$('#authSubmit').disabled=true;
  try{const data=await request(`/api/${state.authMode}`,{method:'POST',body:JSON.stringify(values)});state.user=data.user;displayProfile();closeAuth();await loadBooks();showToast(state.authMode==='register'?'Аккаунт создан':'С возвращением!')}
  catch(error){$('#authError').textContent=error.message}finally{$('#authSubmit').disabled=false}
};
$('#bookForm').onsubmit=async event=>{event.preventDefault();$('#bookError').textContent='';const values=Object.fromEntries(new FormData(event.currentTarget));values.year=Number(values.year);
  try{const editing=state.editingBookId;const data=editing?await request(`/api/books/${editing}`,{method:'PATCH',body:JSON.stringify(values)}):await request('/api/books',{method:'POST',body:JSON.stringify(values)});if(editing){const index=state.books.findIndex(book=>Number(book.id)===editing);if(index>=0)state.books[index]=data.book}else state.books.unshift(data.book);state.status='';closeBookModal();readLibraryRoute();showToast(editing?'Изменения сохранены':'Книга добавлена')}
  catch(error){$('#bookError').textContent=error.message}
};
$('#modalClose').onclick=closeAuth;$('#bookModalClose').onclick=closeBookModal;
$('#modalBackdrop').onclick=event=>{if(event.target===$('#modalBackdrop'))closeAuth()};$('#bookBackdrop').onclick=event=>{if(event.target===$('#bookBackdrop'))closeBookModal()};
document.addEventListener('keydown',event=>{if(event.key==='Escape'){closeAuth();closeBookModal()}});
async function init(){try{const account=await request('/api/me');state.user=account.user;displayProfile();await loadBooks();readLibraryRoute()}catch(error){showToast(error.message)}}
init();

const noteField = $('#profileNotes textarea');
const noteResizeHandle = document.createElement('span');
noteResizeHandle.className = 'note-resize-handle';
noteResizeHandle.setAttribute('aria-hidden', 'true');
noteField.after(noteResizeHandle);

noteResizeHandle.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  const pointerId = event.pointerId;
  const startHeight = noteField.getBoundingClientRect().height;
  const startY = event.clientY + window.scrollY;
  let pointerY = event.clientY;
  let frame;
  noteResizeHandle.setPointerCapture(pointerId);

  function resize() {
    const edgeDistance = window.innerHeight - pointerY;
    if (edgeDistance < 44) {
      window.scrollBy({top: Math.min(20, (44 - edgeDistance) / 3), behavior: 'instant'});
    }
    noteField.style.height = Math.max(90, startHeight + pointerY + window.scrollY - startY) + 'px';
    frame = requestAnimationFrame(resize);
  }
  function move(moveEvent) {
    if (moveEvent.pointerId === pointerId) pointerY = moveEvent.clientY;
  }
  function stop(stopEvent) {
    if (stopEvent.pointerId !== pointerId) return;
    cancelAnimationFrame(frame);
    noteResizeHandle.removeEventListener('pointermove', move);
    noteResizeHandle.removeEventListener('lostpointercapture', stop);
  }
  noteResizeHandle.addEventListener('pointermove', move);
  noteResizeHandle.addEventListener('lostpointercapture', stop);
  frame = requestAnimationFrame(resize);
});
