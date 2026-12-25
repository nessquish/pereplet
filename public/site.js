const form=document.querySelector('#siteAuthForm');
const escapeText=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

if(form){
  const mode=location.pathname==='/register'?'register':'login';
  const registering=mode==='register';
  const nameField=document.querySelector('#authNameField');
  nameField.classList.toggle('hidden',!registering);
  form.elements.name.required=registering;
  form.elements.password.autocomplete=registering?'new-password':'current-password';
  document.title=`${registering?'Регистрация':'Вход'} — Переплёт`;
  document.querySelector('#formTitle').textContent=registering?'Создать аккаунт':'Войти';
  document.querySelector('#formSubtitle').textContent=registering?'Создайте аккаунт и соберите свою библиотеку.':'Продолжите с того места, где остановились.';
  document.querySelector('#authHeadline').innerHTML=registering?'Начните свою<br><em>книжную историю.</em>':'С возвращением<br>к своим <em>историям.</em>';
  document.querySelector('#authStoryText').textContent=registering?'Отмечайте прочитанное, собирайте планы и храните любимые истории в одном месте.':'Ваша полка уже ждёт. Войдите, чтобы продолжить чтение.';
  document.querySelector('#siteAuthSubmit').innerHTML=registering?'Создать аккаунт <span>↗</span>':'Войти <span>↗</span>';
  document.querySelector('#authSwitchCopy').innerHTML=registering?'Уже есть аккаунт? <a href="/login">Войти</a>':'Впервые здесь? <a href="/register">Создать аккаунт</a>';
  document.querySelector('#loginTab').classList.toggle('active',!registering);
  document.querySelector('#registerTab').classList.toggle('active',registering);
  document.querySelector('#headerLogin').classList.toggle('hidden',!registering);
  document.querySelector('#headerRegister').classList.toggle('hidden',registering);
  form.onsubmit=async event=>{
    event.preventDefault();
    const error=document.querySelector('#siteAuthError'),button=document.querySelector('#siteAuthSubmit');
    error.textContent='';button.disabled=true;
    try{
      const response=await fetch(`/api/${mode}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
      const data=await response.json();if(!response.ok)throw new Error(data.error||'Не удалось выполнить запрос');
      location.href='/library';
    }catch(err){error.textContent=err.message}finally{button.disabled=false}
  };
  setTimeout(()=>form.elements.email.focus(),80);
}

if(!form){
  fetch('/api/me').then(response=>response.json()).then(({user})=>{
    if(!user)return;
    const actions=document.querySelector('.site-actions');
    actions.innerHTML=`<span class="site-user">${escapeText(user.name)}</span><a class="site-register" href="/library">Моя библиотека</a>`;
  }).catch(()=>{});
}
