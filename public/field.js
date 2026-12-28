// Field view (?view=field). See the contract at the top of plan.js.
(() => {
  Planner.registerTab('field', (panel) => {
    const message = document.createElement('div');
    message.className = 'empty-state';
    message.textContent = 'Not built yet';
    panel.replaceChildren(message);
  });
})();
