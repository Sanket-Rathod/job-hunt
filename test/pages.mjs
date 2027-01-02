// Small copies of the form layouts used by each site. No real employer is contacted.
const script = (body) => `<script>
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)]
const send=async(data,done=true)=>{await fetch(location.pathname,{method:'POST',body:JSON.stringify({data})});if(done)document.body.innerHTML='<h1>Your application was successfully submitted.</h1>'}
function combo(input,options,async){const menu=document.createElement('div');input.parentElement.after(menu);const show=()=>{menu.innerHTML='';if(async&&input.value.length<3)return;options.filter(o=>!input.value||o.toLowerCase().includes(input.value.toLowerCase())).forEach(o=>{const d=document.createElement('div');d.setAttribute('role','option');d.textContent=o;d.onclick=()=>{menu.innerHTML='';input.value='';let v=input.parentElement.querySelector('.select__single-value');if(!v){v=document.createElement('div');v.className='select__single-value';input.before(v)}v.textContent=o;input.dataset.v=o;input.onchosen?.(o)};menu.append(d)})};input.onclick=show;input.oninput=()=>setTimeout(show,async?300:0);input.onkeydown=e=>{if(e.key==='Escape'){menu.innerHTML='';input.value=''}}}
${body}</script>`
const ashbyField = (id, label, inner) => `<div data-field-path="${id}" class="ashby-application-form-field-entry"><label class="ashby-application-form-question-title _required_x" for="${id}">${label}</label>${inner}</div>`
const yesno = (id) => `<div role="group"><button type="button" aria-pressed="false">Yes</button><button type="button" aria-pressed="false">No</button><input type="checkbox" tabindex="-1" name="${id}"></div>`
const ashby = (confirm) => `<div>
${ashbyField('n', 'Name', '<input id="n" required>')}${ashbyField('e', 'Email', '<input id="e" type="email" required>')}
${ashbyField('r', 'Resume', '<input type="file" id="r" required style="display:none"><p>or drag and drop</p>')}
${ashbyField('a', 'Are you legally authorized to work in the United States?', yesno('a'))}
${ashbyField('s', 'Will you now or in the future require visa sponsorship?', yesno('s'))}
${confirm ? ashbyField('z', 'Are you in an Americas time zone?', yesno('z')) : ''}
${ashbyField('c', 'What country are you based in?', '<div><input id="c" role="combobox" placeholder="Start typing..."></div>')}
<button id="go">Submit Application</button></div>${script(`
$$('[role=group] button').forEach(b=>b.onclick=()=>$$('button',b.parentElement).forEach(x=>x.setAttribute('aria-pressed',x===b)))
combo($('#c'),['Canada','United States'],true)
const v=id=>$('[data-field-path='+id+'] [aria-pressed=true]')?.innerText
$('#go').onclick=()=>send({name:$('#n').value,email:$('#e').value,auth:v('a'),sponsor:v('s'),zone:v('z'),country:$('#c').dataset.v,file:$('#r').files[0]?.name},${confirm})`)}`

const select = (id, label, required = true) => `<div class="field-wrapper"><div class="select__container"><label id="${id}-label" for="${id}">${label}${required ? '<span aria-hidden="true">*</span>' : ''}</label><div><div><input id="${id}" class="select__input" role="combobox" aria-labelledby="${id}-label" aria-required="${required}"></div><input required tabindex="-1" aria-hidden="true"></div></div></div>`
const greenhouse = `<form onsubmit="return false">
<div class="field-wrapper"><label for="first_name">First Name*</label><input id="first_name" aria-required="true"></div>
<div class="field-wrapper"><label for="last_name">Last Name*</label><input id="last_name" aria-required="true"></div>
<div class="field-wrapper"><label for="email">Email*</label><input id="email" aria-required="true"></div>
<fieldset><legend>Phone</legend>${select('country', 'Country')}<div><label for="phone">Phone*</label><input id="phone" type="tel" aria-required="true"></div></fieldset>
<div role="group" aria-labelledby="upload-label-resume" aria-required="true"><div id="upload-label-resume" class="upload-label">Resume/CV*</div><label for="resume">Attach</label><input id="resume" type="file"></div>
${select('q1', 'Will you now or in the future require sponsorship for a visa to remain in your current location?')}<div id="extra"></div>
<div class="field-wrapper"><fieldset aria-required="true"><legend>Which of these have you done hands-on? *</legend>${['MCP', 'Tracing', 'Routing'].map((name, index) => `<div><input type="checkbox" required id="k${index}" name="k[]"><label for="k${index}">${name}</label></div>`).join('')}</fieldset></div>
${select('gender', 'Gender', false)}<button type="submit" id="go">Submit application</button></form>${script(`
combo($('#country'),['Canada +1','United States Minor Outlying Islands +1','United States +1']);combo($('#gender'),['Male','Female','Decline To Self Identify']);combo($('#q1'),['Yes','No'])
$('#q1').onchosen=o=>{if(o==='Yes')$('#extra').innerHTML='<div class="field-wrapper"><label for="w">Which visa do you hold?*</label><input id="w" aria-required="true"></div>'}
$('#go').onclick=()=>send({first:$('#first_name').value,last:$('#last_name').value,country:$('#country').dataset.v,phone:$('#phone').value,sponsor:$('#q1').dataset.v,which:$('#w')?.value,skills:$$('[name="k[]"]').filter(x=>x.checked).map(x=>x.labels[0].innerText),gender:$('#gender').dataset.v,file:$('#resume').files[0]?.name})`)}`

const workableText = (id, label) => `<label><span><span><strong>*</strong></span><span id="${id}_label"><strong>${label}</strong></span></span><div><input id="${id}" name="${id}" aria-labelledby="${id}_label" aria-required="true" required></div></label>`
const workable = `<form onsubmit="return false">${workableText('firstname', 'First name')}${workableText('lastname', 'Last name')}${workableText('email', 'Email')}
<div><span><strong>*</strong><span id="x1_label"><strong>Resume</strong></span></span><div><label tabindex="0" role="button" for="input_files_input_x1" id="description_x1">Choose file</label><input data-ui="resume" tabindex="-1" id="input_files_input_x1" type="file" aria-labelledby="x1_label description_x1" required></div></div>
<label><span id="cover_label">Cover letter</span> (Optional)<textarea id="cover_letter" aria-labelledby="cover_label"></textarea></label>
<button id="go">Submit application</button></form>${script("$('#go').onclick=()=>send({first:$('#firstname').value,last:$('#lastname').value,cover:$('#cover_letter').value,file:$('[type=file]').files[0]?.name})")}`

const leverText = (name, label) => `<li class="application-question"><div class="application-label"><div>${label}<span>✱</span></div></div><div class="application-field"><input name="${name}" required></div></li>`
const leverRadio = (name, label, options, required) => `<li class="application-question"><div class="application-label">${label}${required ? '✱' : ''}</div><div class="application-field"><ul>${options.map((option) => `<li><label><input type="radio" name="${name}" value="${option}" ${required ? 'required' : ''}><span>${option}</span></label></li>`).join('')}</ul></div></li>`
const lever = `<form onsubmit="return false"><ul><li class="application-question"><label><div class="application-label">Resume/CV ✱</div><div class="application-field"><input type="file" name="resume" id="resume-upload-input"></div></label></li>
<li class="application-question"><label><div class="application-label">Full name✱</div><div class="application-field"><input name="name" required></div></label></li>
${leverText('email', 'Email')}
${leverText('auth', 'Are you legally authorized to work in the United States?')}
${leverRadio('sponsor', 'Do you require visa sponsorship?', ['No', 'Yes'], true)}${leverRadio('relocate', 'Are you willing to relocate?', ['Yes', 'No'])}${leverRadio('age', 'What is your age range?', ['21-29', '30-39'])}
</ul><button type="button" id="go">SUBMIT APPLICATION</button></form>${script(`
const v=n=>$('[name='+n+']:checked')?.value??''
$('#go').onclick=()=>send({name:$('[name=name]').value,auth:$('[name=auth]').value,sponsor:v('sponsor'),relocate:v('relocate'),age:v('age'),file:$('[type=file]').files[0]?.name})`)}`

const wd = (id, label, inner) => `<div data-automation-id="formField-${id}"><label for="${id}">${label}<abbr>*</abbr></label>${inner}</div>`
const menu = (id, label) => wd(id, label, `<button id="${id}" name="${id}" aria-haspopup="listbox" aria-required="true">Select One</button>`)
const workday = `<a href="#" data-automation-id="applyManually">Apply Manually</a>${script(`
const D={jobs:[],schools:[]};const root=document.createElement('main');document.body.append(root)
const step=(n,html)=>{root.innerHTML='<div data-automation-id="progressBar"><div data-automation-id="progressBarActiveStep">current step '+n+' of 4 '+['','My Information','My Experience','Application Questions','Review'][n]+'</div></div>'+html+'<div><button data-automation-id="pageFooterNextButton">'+(n===4?'Submit':'Save and Continue')+'</button></div>'}
const next=f=>$('[data-automation-id=pageFooterNextButton]').onclick=f
const menus=(sel,options)=>$$(sel).forEach(b=>b.onclick=()=>{$$('.pop').forEach(x=>x.remove());const p=document.createElement('div');p.className='pop';options.forEach(o=>{const d=document.createElement('div');d.setAttribute('role','option');d.textContent=o;d.onclick=()=>{b.textContent=o;setTimeout(()=>p.remove(),150)};p.append(d)});document.body.append(p)})
document.addEventListener('keydown',e=>{if(e.key==='Escape')$$('.pop').forEach(x=>x.remove())})
const date=n=>'<div data-automation-id="formField-'+n+'"><label>'+n+'</label><input data-automation-id="dateSectionMonth-input" size="2" aria-label="Month"><input data-automation-id="dateSectionYear-input" size="4" aria-label="Year"></div>'
const f=(n,l)=>'<div data-automation-id="formField-'+n+'"><label>'+l+'</label><input name="'+n+'" aria-label="'+l+'"></div>'
$('a').onclick=e=>{e.preventDefault();e.target.remove();root.innerHTML='<input type="password">';setTimeout(one,1200)}
function one(){step(1,${JSON.stringify(wd('firstName', 'First Name', '<input id="firstName" aria-required="true">') + menu('phoneType', 'Phone Device Type') + wd('source', 'How Did You Hear About Us?', '<div data-automation-id="multiSelectContainer"><span class="picked"></span><input id="source" aria-required="true"></div>'))});{const show=(rows,then)=>{$$('.pop').forEach(x=>x.remove());const p=document.createElement('div');p.className='pop';rows.forEach(o=>{const d=document.createElement('div');d.setAttribute('role','option');d.dataset.automationId='menuItem';d.innerHTML='<div data-automation-id="promptOption">'+o+'</div>';d.onclick=()=>then(o);p.append(d)});document.body.append(p)};$('#source').onclick=()=>show(['Job Board','Company Careers Page'],()=>show(['Careers Site'],o=>{$('.picked').innerHTML='<div role="option" data-automation-id="selectedItem">'+o+'</div>';D.source=o;$$('.pop').forEach(x=>x.remove())}))};menus('#phoneType',['Home','Mobile']);next(()=>{D.first=$('#firstName').value;D.phoneType=$('#phoneType').innerText;setTimeout(two,200)})}
function two(){step(2,'<div role="group" id="W"><h3>Work Experience</h3><div class="list"></div><button>Add</button></div><div role="group" id="E"><h3>Education</h3><div class="list"></div><button>Add</button></div><div data-automation-id="formField-resume"><label>Resume/CV</label><input type="file" id="f" data-automation-id="file-upload-input-ref"></div>')
$('#W>button').onclick=()=>{const d=document.createElement('div');d.setAttribute('role','group');d.setAttribute('aria-labelledby','Work-Experience-'+($$('#W .list>div').length+1)+'-panel');d.innerHTML=f('jobTitle','Job Title*')+f('companyName','Company*')+f('location','Location')+'<div data-automation-id="formField-currentlyWorkHere"><label><input type="checkbox" name="currentlyWorkHere">I currently work here</label></div>'+date('startDate')+date('endDate')+'<div data-automation-id="formField-roleDescription"><label>Role Description</label><textarea></textarea></div>';$('#W .list').append(d)}
$('#E>button').onclick=()=>{const d=document.createElement('div');d.setAttribute('role','group');d.dataset.fkitId='education-'+$$('#E .list>div').length;d.innerHTML=f('schoolName','School')+'<div data-automation-id="formField-degree"><label>Degree</label><button name="degree" aria-haspopup="listbox">Select One</button></div>'+'<div data-automation-id="formField-fieldOfStudy"><label>Field of Study</label><div data-automation-id="multiSelectContainer"><input class="study"></div></div>'+f('gradeAverage','GPA')+['firstYearAttended','lastYearAttended'].map(k=>'<div data-automation-id="formField-'+k+'"><label>'+k+'</label><input role="spinbutton" data-automation-id="dateSectionYear-input"></div>').join('');$('#E .list').append(d);const s=$('.study',d);s.onclick=()=>setTimeout(()=>{s.dataset.open=1;const u=document.createElement('div');u.className='pop';u.innerHTML='<div role="option">Accounting</div>';if(!$('.pop'))document.body.append(u)},400);s.onkeydown=e=>{if(e.key!=='Enter'||!s.dataset.open)return;$$('.pop').forEach(x=>x.remove());const u=document.createElement('div');u.className='pop';const take=x=>{u.remove();$('[data-automation-id=selectedItem]',d)?.remove();const c=document.createElement('div');c.dataset.automationId='selectedItem';c.textContent=x;s.before(c)};const hits=['Computer Engineering','Computer Science'].filter(x=>s.value.split(' ').every(w=>x.includes(w)));hits.forEach(x=>{const o=document.createElement('div');o.setAttribute('role','option');o.textContent=x;o.onclick=()=>take(x);u.append(o)});if(hits.length===1){take(hits[0]);return}document.body.append(u)};menus('[name=degree]',["Bachelor's Degree","Master's Degree"])}
$('#E>button').click();{const d=$('#E .list>div');$('[name=schoolName]',d).value='Older School';$('[name=degree]',d).textContent="Bachelor's Degree";const x=document.createElement('button');x.textContent='Delete';x.onclick=()=>d.remove();d.append(x)}
next(()=>{D.file=$('#f').files[0]?.name;D.jobs=$$('#W .list>div').map(d=>[$('[name=jobTitle]',d).value,$('[name=companyName]',d).value,$('[name=currentlyWorkHere]',d).checked,$$('[data-automation-id=formField-startDate] input',d).map(x=>x.value).join('/')]);D.schools=$$('#E .list>div').map(d=>[$('[name=schoolName]',d).value,$('[name=degree]',d).innerText,$('[data-automation-id=selectedItem]',d)?.textContent,$('[data-automation-id=formField-firstYearAttended] input',d).value,$('[data-automation-id=formField-lastYearAttended] input',d).value]);three()})}
function three(){step(3,${JSON.stringify('<fieldset><legend><div><p><span>Will you now or in the future require visa sponsorship?<abbr title="required">*</abbr></span></p></div></legend><button id="q" name="q" aria-haspopup="listbox" aria-label=" Select One Required">Select One</button></fieldset>')});menus('#q',['Yes','No']);next(()=>{D.sponsor=$('#q').innerText;four()})}
function four(){step(4,'<p>Review</p><p>'+D.phoneType+'</p><p>'+D.sponsor+'</p>');next(()=>send(D))}`)}`

const code = `<main><label for="n">Name*</label><input id="n" required><label for="m">Email*</label><input id="m" required><label for="resume">Resume</label><input id="resume" type="file"><button id="go">Submit application</button></main>${script(`
let asked=false
$('#go').onclick=()=>{if(!asked){asked=true;$('#go').insertAdjacentHTML('beforebegin','<label for="security-input-0">Security code</label><input id="security-input-0">');return}if($('#security-input-0').value==='AB12')send({name:$('#n').value})}`)}`
const framed = '<iframe src="/lever" width="900" height="900"></iframe>'

// The same form behind an account page. Accounts live in the page's own storage, as on a real site.
const account = (already) => workday.replace("root.innerHTML='<input type=\"password\">';setTimeout(one,1200)", () => `
const users=JSON.parse(localStorage.users||'{}');${already ? "users['a@b.co']='Other-pass-1';" : ''}
const box=(n,t)=>'<input data-automation-id="'+n+'" type="'+t+'">'
const err=t=>{$$('[role=alert]').forEach(x=>x.remove());const d=document.createElement('div');d.setAttribute('role','alert');d.textContent=t;root.append(d)}
const make=()=>{root.innerHTML=box('email','text')+box('password','password')+box('verifyPassword','password')+box('createAccountCheckbox','checkbox')+'<button data-automation-id="createAccountSubmitButton">Create Account</button><button data-automation-id="signInLink">Sign In</button>'
$('[data-automation-id=signInLink]').onclick=enter
$('[data-automation-id=createAccountSubmitButton]').onclick=()=>{const [m,p,v]=$$('input').map(x=>x.value);if(!$('[type=checkbox]').checked||p!==v)return err('Check the form');if(users[m])return err('This email is already in use');users[m]=p;localStorage.users=JSON.stringify(users);enter()}}
const enter=()=>{root.innerHTML=box('email','text')+box('password','password')+'<button data-automation-id="signInSubmitButton">Sign In</button><button data-automation-id="createAccountLink">Create Account</button>'
$('[data-automation-id=createAccountLink]').onclick=make
$('[data-automation-id=signInSubmitButton]').onclick=()=>{window.tries=(window.tries||0)+1;const [m,p]=$$('input').map(x=>x.value);users[m]===p?setTimeout(one,300):err('Wrong email or password')}}
make()`)

export const pages = {
  'workday-new': account(false),
  'workday-old': account(true),
  // The last page shows another choice than the one that was made.
  'workday-wrong': workday.replace("'+D.sponsor+'", 'Something else'),
  // The first press is ignored, and the page redraws itself and empties the boxes.
  'workday-slow': account(false).replace("$('[data-automation-id=createAccountSubmitButton]').onclick=()=>{", (start) => `${start}if(!window.awake){window.awake=1;$('input').forEach(x=>{x.value=''});return};`),
  code,
  newsletter: `<label for="m">Email*</label><input id="m" required><button onclick="fetch(location.pathname,{method:'POST',body:'{}'})">Submit</button>`,
  framed,
  ashby: ashby(true),
  silent: ashby(false),
  // Every answer is saved at once, and Submit does nothing while a save is on its way.
  saving: ashby(true).replace("const v=id=>", (start) => `let saves=0;const save=()=>{saves++;fetch('/save',{method:'POST',body:'{}'}).finally(()=>saves--)};document.addEventListener('input',save);document.addEventListener('click',e=>{if(e.target.id!=='go')save()});${start}`).replace("$('#go').onclick=()=>", (start) => `${start}saves?0:`),
  greenhouse,
  workable,
  lever,
  workday,
  challenge: '<h1>Please verify you are a human</h1>',
  signin: '<form><input type="email"><input type="password"><button>Sign in</button></form>',
}
