
const form = document.querySelector('#application-form');
const dialog = document.querySelector('#application-dialog');
const applicationRole = document.querySelector('#application-role');
const applicationStatus = document.querySelector('#application-status');
const confirmation = document.querySelector('#application-confirmation');
const submit = document.querySelector('#application-submit');
const closeDialog = document.querySelector('#application-close');
let selectedRole;
let submissionPending = false;

function openApplication(role) {
  selectedRole = role;
  form.reset();
  applicationRole.textContent = `${role.title} · ${role.employer}`;
  applicationStatus.textContent = '';
  confirmation.textContent = '';
  dialog.showModal();
}

closeDialog.addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', (event) => {
  if (submissionPending) event.preventDefault();
});
form.addEventListener('input', (event) => {
  event.target.setCustomValidity('');
});
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submissionPending || !selectedRole) return;

  const name = form.elements.namedItem("name");
  const email = form.elements.namedItem("email");
  const statement = form.elements.namedItem("statement");
  const portfolio = form.elements.namedItem('portfolioUrl');
  portfolio.value = portfolio.value.trim();
  const url = URL.parse(portfolio.value);
  if (portfolio.value && (!url || url.protocol !== 'https:' || url.username || url.password)) {
    portfolio.setCustomValidity('Enter a complete HTTPS portfolio URL without credentials.');
  }
  name.value = name.value.trim();
  email.value = email.value.trim();
  statement.value = statement.value.trim();
  if (name.value.length < 2) name.setCustomValidity('Enter at least 2 characters.');
  if (statement.value.length < 20) statement.setCustomValidity('Enter at least 20 characters.');
  if (!form.reportValidity()) return;

  submissionPending = submit.disabled = closeDialog.disabled = true;
  applicationStatus.textContent = 'Submitting application…';
  try {
    const response = await fetch(`/api/internships/${selectedRole.id}/applications`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: name.value, email: email.value, statement: statement.value, portfolioUrl: portfolio.value }),
    });
    const result = await response.json();
    if (response.status !== 202) {
      applicationStatus.textContent = response.status < 500 && result.error?.message
        ? result.error.message
        : 'The application could not be confirmed. Try again.';
      const [firstField] = Object.keys(result.error?.details ?? {});
      if (['name', 'email', 'statement', 'portfolioUrl'].includes(firstField)) form.elements.namedItem(firstField).focus();
      return;
    }
    confirmation.textContent = `Application received for ${selectedRole.title}.`;
    form.reset();
    dialog.close();
  } catch {
    applicationStatus.textContent = 'The application could not be confirmed. Check your connection and try again.';
  } finally {
    submissionPending = submit.disabled = closeDialog.disabled = false;
  }
});

const query = document.querySelector('#query');
const domain = document.querySelector('#domain');
const mode = document.querySelector('#mode');
const clear = document.querySelector('#clear');
const status = document.querySelector('#status');
const results = document.querySelector('#results');
const notice = document.querySelector('#notice');
const noticeTitle = document.querySelector('#notice-title');
const noticeCopy = document.querySelector('#notice-copy');
const retry = document.querySelector('#retry');
const template = document.querySelector('#card-template');
const fields = ['title', 'employer', 'domain', 'mode', 'location', 'duration', 'description'];
let internships = [];

function showNotice(title, copy, canRetry = false) {
  noticeTitle.textContent = title;
  noticeCopy.textContent = copy;
  retry.hidden = !canRetry;
  notice.hidden = false;
}

function render() {
  const terms = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = internships.filter((role) => {
    const searchable = fields.map((field) => role[field]).join(' ').toLowerCase();
    return (!domain.value || role.domain === domain.value)
      && (!mode.value || role.mode === mode.value)
      && terms.every((term) => searchable.includes(term));
  });

  const cards = document.createDocumentFragment();
  for (const role of matches) {
    const card = template.content.cloneNode(true);
    for (const field of card.querySelectorAll('[data-field]')) {
      field.textContent = role[field.dataset.field];
    }
    const apply = card.querySelector('[data-apply]');
    apply.setAttribute('aria-label', `Apply for ${role.title} at ${role.employer}`);
    apply.addEventListener('click', () => openApplication(role));
    cards.append(card);
  }
  results.replaceChildren(cards);
  status.textContent = matches.length === 1 ? '1 internship' : `${matches.length} internships`;
  notice.hidden = true;
  if (!matches.length) {
    if (internships.length) {
      showNotice('No matching internships', 'Try a different keyword or clear your filters.');
    } else {
      showNotice('No internships available', 'Check back for new listings.');
    }
  }
}

async function loadInternships() {
  const returnFocus = document.activeElement === retry;
  query.disabled = domain.disabled = mode.disabled = clear.disabled = true;
  retry.disabled = true;
  if (!returnFocus) notice.hidden = true;
  status.textContent = 'Loading internships…';

  try {
    const response = await fetch('/api/internships?limit=100');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const firstPage = await response.json();
    const data = firstPage.data;
    if (!Array.isArray(data) || !Number.isSafeInteger(firstPage.pagination?.totalPages)) {
      throw new Error('Invalid internship response');
    }
    for (let page = 2; page <= firstPage.pagination.totalPages; page += 1) {
      const next = await fetch(`/api/internships?limit=100&page=${page}`);
      if (!next.ok) throw new Error(`HTTP ${next.status}`);
      const records = (await next.json()).data;
      if (!Array.isArray(records)) throw new Error('Invalid internship response');
      data.push(...records);
    }
    if (!Array.isArray(data) || !data.every((role) =>
      role && typeof role.id === 'string' && /^INT-[A-Z0-9]{3,16}$/.test(role.id) && fields.every((field) => typeof role[field] === 'string' && role[field].trim())
    )) throw new Error('Invalid internship records');

    internships = data;
    const domains = [...new Set(data.map((role) => role.domain))].sort();
    domain.replaceChildren(new Option('All domains', ''), ...domains.map((name) => new Option(name, name)));
    const modes = [...new Set(data.map((role) => role.mode))].sort();
    mode.replaceChildren(new Option('All work modes', ''), ...modes.map((name) => new Option(name, name)));
    query.disabled = domain.disabled = mode.disabled = clear.disabled = false;
    render();
    if (returnFocus) query.focus();
  } catch {
    results.replaceChildren();
    status.textContent = 'Internships could not be loaded.';
    showNotice('Listings are unavailable', 'Try loading the internships again.', true);
    retry.disabled = false;
    if (returnFocus) retry.focus();
  }
}

query.addEventListener('input', render);
domain.addEventListener('change', render);
mode.addEventListener('change', render);
clear.addEventListener('click', () => {
  query.value = '';
  domain.value = '';
  mode.value = '';
  render();
  query.focus();
});
retry.addEventListener('click', loadInternships);
loadInternships();
