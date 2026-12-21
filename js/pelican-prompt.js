(() => {
  const panel = document.getElementById("pelican-prompt");
  const question = document.getElementById("pelican-question");
  const copy = document.getElementById("pelican-copy-button");
  const status = document.getElementById("pelican-copy-status");
  const useModel = document.getElementById("pelican-use-model");
  const mode = DATA.pelicanModes.find(item => item.id === "html2d");

  Pages.mount.pelican = () => {
    document.getElementById("pelican-prompt-slot").replaceWith(panel);
    question.textContent = mode.prompt;
    copy.hidden = false;
    useModel.hidden = false;
  };

  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(question.textContent);
      status.textContent = "已复制";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(question);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = document.execCommand("copy") ? "已复制" : "原题已选中，请使用系统复制。";
    }
  });

  useModel.addEventListener("click", () => {
    document.getElementById("pel-subject").value = "pelican";
    const variant = document.querySelector('[data-select-wrap="pel-variant"]');
    variant.querySelector('[data-value="html2d"]').click();
    const picker = document.querySelector('[data-select-wrap="pel-model"] .select-btn');
    picker.focus({ preventScroll: true });
    picker.scrollIntoView({ block: "center" });
  });
})();
