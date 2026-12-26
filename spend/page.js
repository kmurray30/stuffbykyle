exports.spendPage = `    <header class="bar">
      <h1>Spend<span>.</span></h1>
      <a class="btn" href="/admin">All projects</a>
    </header>
    <main class="spend" id="spend" hidden>
      <div class="filters">
        <div class="seg" id="ranges" role="group" aria-label="Time window"></div>
        <span id="custom" hidden><label>From <input type="date" id="from"></label> <label>to <input type="date" id="to"></label></span>
        <label>Subscriptions and invoices
          <select id="mode"><option value="billed">on the day billed</option><option value="spread">spread over their period</option></select>
        </label>
      </div>
      <section class="panel">
        <p class="big" id="total"></p>
        <p id="compare"></p>
        <p id="gaps"></p>
        <div id="chart"></div>
      </section>
      <section class="panel">
        <h2>By provider</h2>
        <div id="providers"></div>
      </section>
      <section class="panel">
        <h2>Entered by hand</h2>
        <p>Subscriptions, and payments no provider will report. For a provider that is connected below, leave out credit top-ups: its usage is already counted.</p>
        <div class="scroll"><table id="entries"></table></div>
        <form id="entry">
          <label>Paid to <input name="provider" list="names" maxlength="80" required><datalist id="names"></datalist></label>
          <label>For <input name="item" maxlength="80" placeholder="Pro plan"></label>
          <label>Dollars <input name="usd" type="number" step="0.01" required></label>
          <label>Billed <select name="cadence"><option value="monthly">monthly</option><option value="yearly">yearly</option><option value="quarterly">every 3 months</option><option value="once">once</option></select></label>
          <label>First billed <input name="start" type="date" required></label>
          <label>Cancelled from <input name="end" type="date"></label>
          <div><button class="btn" id="save">Add</button> <button class="btn" type="button" id="cancel" hidden>Cancel</button></div>
        </form>
        <p class="error" id="entry-error" role="alert"></p>
      </section>
      <section class="panel">
        <div class="bar"><h2>What is connected</h2><button class="btn" type="button" id="sync">Read again now</button></div>
        <div class="scroll"><table id="status"></table></div>
      </section>
    </main>
    <p id="loading">Loading…</p>
    <div id="tip" role="status" hidden></div>`;
