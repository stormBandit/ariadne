// Pre-publish tab. See the contract at the top of plan.js.
(() => {
  Planner.registerTab('prepublish', (panel) => {
    const message = document.createElement('div');
    message.className = 'empty-state';
    message.textContent = 'Not built yet';
    panel.replaceChildren(message);
  });
})();
