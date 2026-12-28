// Hook tab. See the contract at the top of plan.js.
(() => {
  Planner.registerTab('hook', (panel) => {
    const message = document.createElement('div');
    message.className = 'empty-state';
    message.textContent = 'Not built yet';
    panel.replaceChildren(message);
  });
})();
