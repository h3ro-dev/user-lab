(() => {
  const rows=Array.from(document.querySelectorAll('.case'));
  const search=document.querySelector('#search');
  const buttons=Array.from(document.querySelectorAll('[data-filter]'));
  const selects=Array.from(document.querySelectorAll('[data-field]'));
  let filter='all';
  const show=()=>{
    let n=0;
    for(const row of rows){
      const selected=filter==='all'||row.dataset.status===filter;
      const match=!search.value||row.textContent.toLowerCase().includes(search.value.toLowerCase());
      const included=selects.every(s=>!s.value||row.dataset[s.dataset.field]===s.value);
      row.hidden=!(selected&&match&&included);
      if(!row.hidden)n++;
    }
    buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.filter===filter)));
    document.querySelector('#showing').textContent=n+' of '+rows.length+' cases';
  };
  search?.addEventListener('input',show);
  selects.forEach(s=>s.addEventListener('change',show));
  buttons.forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;show()}));
  function follow(){
    const el=document.getElementById(location.hash.slice(1));
    if(!el?.classList.contains('case'))return;
    if(el.hidden){filter='all';search.value='';selects.forEach(s=>s.value='');show()}
    el.open=true;
    el.scrollIntoView({block:'start'});
  }
  window.addEventListener('hashchange',follow);
  document.addEventListener('click',async e=>{
    if(e.target.matches('a[href^="#"]')&&e.target.hash===location.hash)follow();
    if(!e.target.matches('.copy'))return;
    const button=e.target,cmd=button.parentNode.querySelector('code');
    try{
      await navigator.clipboard.writeText(cmd.textContent);
      button.textContent='Copied';
    }catch{
      const range=document.createRange();
      range.selectNodeContents(cmd);
      const select=window.getSelection();
      select.removeAllRanges();
      select.addRange(range);
      button.textContent='Selected';
    }
    setTimeout(()=>button.textContent='Copy command',1800);
  });
  if(search)show();
  follow();
})();
