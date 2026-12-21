import {
  BrowserProvider, Contract, formatEther, id, parseEther,
} from "ethers";
import type { Eip1193Provider, JsonRpcSigner, TransactionResponse } from "ethers";
import escrowArtifact from "../artifacts/contracts/EquipmentEscrow.sol/EquipmentEscrow.json";
import tokenArtifact from "../artifacts/contracts/ServiceToken.sol/ServiceToken.json";
import registryArtifact from "../artifacts/contracts/ServiceRegistry.sol/ServiceRegistry.json";
import "./style.css";

interface Wallet extends Eip1193Provider {
  on(event: string, listener: () => void): void;
}

interface Deployment {
  chainId: number;
  token: string;
  escrow: string;
  registry: string;
  provider: string;
  arbiter: string;
}

interface Order {
  customer: string;
  provider: string;
  arbiter: string;
  status: bigint;
  amount: bigint;
  deliveryDeadline: bigint;
  reviewDeadline: bigint;
  passportId: string;
  serviceReport: string;
  reputationRecorded: boolean;
}

interface Session {
  signer: JsonRpcSigner;
  provider: BrowserProvider;
  escrow: Contract;
  token: Contract;
  registry: Contract;
}

const wallet = (window as Window & { ethereum?: Wallet }).ethereum;
const get = <T extends HTMLElement = HTMLElement>(name: string) => document.getElementById(name) as T;
const create = get<HTMLFormElement>("create");
const statuses = ["Невідома", "Депозит внесено", "Роботу подано", "Спір", "Оплату зараховано", "Повернення зараховано"];
const pageSize = 5n;
let session: Session | undefined;
let generation = 0;
let refreshVersion = 0;
let page = 0n;
let selected: bigint | undefined;
let busy = false;

const errorNames: Record<string, string> = {
  InvalidParticipants: "Потрібні різні адреси замовника, виконавця й арбітра.",
  MissingRole: "Один з учасників не має потрібної ролі.",
  InvalidAmount: "Сума має бути більшою за нуль.",
  InvalidDeadline: "Оберіть майбутній термін.",
  DeadlinePassed: "Термін цієї дії минув.",
  DeadlinePending: "Термін ще не минув.",
  InvalidState: "Ця дія недоступна в поточному стані.",
  UnknownOrder: "Угоду не знайдено.",
  WrongActor: "Цю дію має виконати інший учасник угоди.",
  EnforcedPause: "Операції з угодами призупинено.",
  NothingToWithdraw: "Поки немає доступної виплати.",
  AlreadyRecorded: "Репутацію за цю угоду вже зараховано.",
  ERC20InsufficientAllowance: "Спочатку погодьте витрату токенів.",
  ERC20InsufficientBalance: "У гаманці замало SVC.",
};

function explain(error: unknown): string {
  const issue = error as {
    code?: string | number; data?: string; revert?: { name?: string };
    info?: { error?: { data?: string | { data?: string } } }; message?: string;
  } | null;
  if (issue?.code === "ACTION_REJECTED" || issue?.code === 4001) return "Дію відхилено в гаманці.";
  const nested = issue?.info?.error?.data;
  const data = issue?.data ?? (typeof nested === "string" ? nested : nested?.data);
  if (data && session) {
    for (const contract of [session.escrow, session.token]) {
      try {
        const parsed = contract.interface.parseError(data);
        if (parsed && errorNames[parsed.name]) return errorNames[parsed.name];
      } catch {
        // The other contract may define the error.
      }
    }
  }
  const name = issue?.revert?.name;
  return (name && errorNames[name]) || (error instanceof Error && !issue?.code
    ? error.message : "Транзакцію не вдалося виконати. Перевірте стан угоди й повторіть дію.");
}

async function connect(requestAccounts: boolean): Promise<void> {
  const current = ++generation;
  const previous = session;
  session = undefined;
  selected = undefined;
  page = 0n;
  get("details").hidden = true;
  get("orders").replaceChildren();
  for (const label of ["balance", "credit", "reputation"]) get(label).textContent = "—";
  for (const button of ["fund", "show", "withdraw", "previous", "next"]) get<HTMLButtonElement>(button).disabled = true;
  await previous?.escrow.removeAllListeners().catch(() => undefined);
  await previous?.token.removeAllListeners().catch(() => undefined);
  await previous?.registry.removeAllListeners().catch(() => undefined);
  if (!wallet) {
    get("connection").textContent = "Для роботи потрібен гаманець MetaMask.";
    return;
  }
  try {
    const provider = new BrowserProvider(wallet);
    const accounts = await provider.send(requestAccounts ? "eth_requestAccounts" : "eth_accounts", []);
    if (!accounts.length) {
      get("connection").textContent = "Гаманець не підключено.";
      return;
    }
    const { chainId } = await provider.getNetwork();
    if (chainId !== 31337n && chainId !== 11155111n) {
      throw new Error("Перемкніть MetaMask на локальну мережу 31337 або Sepolia.");
    }
    const response = await fetch(`/deployments/${chainId}.json`, { cache: "no-store" });
    if (!response.ok) throw new Error("Для цієї мережі немає локального файлу розгортання.");
    let addresses: Deployment;
    try {
      addresses = await response.json() as Deployment;
    } catch {
      throw new Error("Спершу розгорніть контракти для цієї мережі.");
    }
    if (BigInt(addresses.chainId) !== chainId || await provider.getCode(addresses.escrow) === "0x") {
      throw new Error("У цій мережі за вказаною адресою немає контракту ескроу.");
    }
    const signer = await provider.getSigner();
    if (current !== generation) return;
    session = {
      signer, provider,
      escrow: new Contract(addresses.escrow, escrowArtifact.abi, signer),
      token: new Contract(addresses.token, tokenArtifact.abi, signer),
      registry: new Contract(addresses.registry, registryArtifact.abi, signer),
    };
    (create.elements.namedItem("provider") as HTMLInputElement).value = addresses.provider;
    (create.elements.namedItem("arbiter") as HTMLInputElement).value = addresses.arbiter;
    get("connection").textContent = `${chainId === 31337n ? "Локальна мережа" : "Sepolia"} · ${signer.address}`;
    for (const contract of [session.escrow, session.token, session.registry]) {
      void contract.on("*", () => void refreshSafely()).catch(() => undefined);
    }
    await refresh();
  } catch (error) {
    if (current === generation) get("connection").textContent = explain(error);
  }
}

async function refresh(): Promise<void> {
  const active = session;
  if (!active) return;
  const version = ++refreshVersion;
  const { escrow, token, registry, signer } = active;
  const offset = page;
  const orderId = selected;
  const [balance, credit, reputation, count, listed, paused, customerRole, block, selectedOrder] = await Promise.all([
    token.balanceOf(signer.address), escrow.claimable(signer.address),
    registry.completedServices(signer.address), escrow.orderCount(),
    escrow.listOrders(offset, pageSize), escrow.paused(),
    registry.hasRole(id("CUSTOMER_ROLE"), signer.address), active.provider.getBlock("latest"),
    orderId === undefined ? undefined : escrow.getOrder(orderId),
  ]);
  if (active !== session || version !== refreshVersion) return;
  get("balance").textContent = `${formatEther(balance)} SVC`;
  get("credit").textContent = `${formatEther(credit)} SVC`;
  get("reputation").textContent = String(reputation);
  get<HTMLButtonElement>("fund").disabled = busy || paused || !customerRole;
  get<HTMLButtonElement>("show").disabled = busy;
  get<HTMLButtonElement>("withdraw").disabled = busy || credit === 0n;
  get<HTMLButtonElement>("previous").disabled = busy || offset === 0n;
  get<HTMLButtonElement>("next").disabled = busy || listed[1] >= count;
  const list = get("orders");
  list.replaceChildren();
  (listed[0] as Order[]).forEach((order, index) => {
    const number = offset + BigInt(index) + 1n;
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = `№${number} · ${statuses[Number(order.status)]} · ${formatEther(order.amount)} SVC`;
    button.addEventListener("click", () => openOrder(number));
    button.disabled = busy;
    item.append(button);
    list.append(item);
  });
  if (!list.childElementCount) {
    const item = document.createElement("li");
    item.textContent = "Угод поки немає.";
    list.append(item);
  }
  if (orderId !== undefined && selectedOrder && block) {
    showOrder(orderId, selectedOrder as Order, active, paused, BigInt(block.timestamp));
  }
}

function openOrder(number: bigint): void {
  if (selected !== number) get<HTMLInputElement>("work").value = "";
  selected = number;
  void refresh().catch((error) => {
    if (selected !== number) return;
    selected = undefined;
    get("details").hidden = true;
    setStatus(explain(error), "error");
  });
}

function showOrder(number: bigint, order: Order, { signer, escrow }: Session, paused: boolean, now: bigint): void {
  get("details").hidden = false;
  get("order-title").textContent = `Угода №${number} · ${statuses[Number(order.status)]}`;
  const facts = get("order-facts");
  facts.replaceChildren();
  const date = (seconds: bigint) => seconds ? new Date(Number(seconds) * 1000).toLocaleString("uk-UA") : "—";
  for (const [label, value] of [
    ["Замовник", order.customer], ["Виконавець", order.provider], ["Арбітр", order.arbiter],
    ["Хеш паспорта", order.passportId], ["Внести звіт до", date(order.deliveryDeadline)],
    ["Перевірити роботу до", date(order.reviewDeadline)], ["Оплата", `${formatEther(order.amount)} SVC`],
  ]) {
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.textContent = value;
    facts.append(term, detail);
  }
  const actions = get("order-actions");
  actions.replaceChildren();
  get("work-label").hidden = true;
  const button = (name: string, action: () => Promise<TransactionResponse>) => {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = name;
    control.disabled = busy;
    control.onclick = () => void transact(async (send) => { await send(name, action); });
    actions.append(control);
  };
  const account = signer.address.toLowerCase();
  const customer = account === order.customer.toLowerCase();
  const provider = account === order.provider.toLowerCase();
  const arbiter = account === order.arbiter.toLowerCase();
  if (!paused && order.status === 1n && provider && now < order.deliveryDeadline) {
    get("work-label").hidden = false;
    button("Подати звіт", () => {
      const report = get<HTMLInputElement>("work").value.trim();
      if (!report) throw new Error("Введіть короткий опис виконаної роботи.");
      return escrow.deliver(number, id(report));
    });
  }
  if (!paused && order.status === 2n && now < order.reviewDeadline) {
    if (customer) button("Підтвердити ремонт", () => escrow.approve(number));
    if (customer || provider) button("Відкрити спір", () => escrow.dispute(number));
  }
  if (!paused && order.status === 3n && arbiter) {
    button("Оплатити виконавцю", () => escrow.resolve(number, true));
    button("Повернути замовнику", () => escrow.resolve(number, false));
  }
  if (!paused && ((order.status === 1n && now >= order.deliveryDeadline) ||
    (order.status === 2n && now >= order.reviewDeadline))) {
    button("Закрити після дедлайну", () => escrow.settleExpired(number));
  }
  if (order.status === 4n && !order.reputationRecorded) {
    button("Записати завершений ремонт", () => escrow.syncReputation(number));
  }
}

function setStatus(message: string, result: string): void {
  const line = get("transaction");
  line.textContent = message;
  line.dataset.result = result;
}

async function refreshSafely(): Promise<void> {
  try { await refresh(); } catch (error) { setStatus(explain(error), "error"); }
}

type Send = (label: string, action: () => Promise<TransactionResponse>) => Promise<void>;

async function transact(action: (send: Send, active: Session) => Promise<void>): Promise<void> {
  const active = session;
  if (!active || busy) return;
  busy = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "#order-actions button, #orders button, #fund, #show, #withdraw, #previous, #next",
  )) button.disabled = true;
  try {
    await action(async (label, submit) => {
      if (active !== session) throw new Error("Акаунт або мережа змінилися.");
      setStatus(`${label} · підтвердь дію в MetaMask`, "pending");
      const transaction = await submit();
      setStatus(`${label} · очікує · ${transaction.hash}`, "pending");
      await transaction.wait();
      setStatus(`${label} · підтверджено · ${transaction.hash}`, "confirmed");
    }, active);
  } catch (error) {
    setStatus(explain(error), "error");
  } finally {
    busy = false;
    await refreshSafely();
  }
}

create.addEventListener("submit", (event) => {
  event.preventDefault();
  void transact(async (send, { signer, provider, escrow, token }) => {
    const fields = new FormData(create);
    const amount = parseEther(String(fields.get("amount")));
    const recipient = String(fields.get("provider"));
    const arbiter = String(fields.get("arbiter"));
    const passport = String(fields.get("passport")).trim();
    if (!passport || amount <= 0n) throw new Error("Укажи ID обладнання і додатну суму.");
    const address = await escrow.getAddress();
    if (await token.balanceOf(signer.address) < amount) throw new Error("У гаманці замало SVC.");
    if (await token.allowance(signer.address, address) < amount) {
      await send("Погодження SVC", () => token.approve(address, amount));
    }
    const block = await provider.getBlock("latest");
    if (!block) throw new Error("Не вдалося прочитати час мережі.");
    const deadline = block.timestamp + Number(fields.get("hours")) * 3600;
    await send("Створення угоди", () => escrow.fund(recipient, arbiter, id(passport), amount, deadline));
  });
});
get<HTMLFormElement>("open").addEventListener("submit", (event) => {
  event.preventDefault();
  openOrder(BigInt(String(new FormData(event.currentTarget as HTMLFormElement).get("id"))));
});
get("previous").onclick = () => { page -= pageSize; void refreshSafely(); };
get("next").onclick = () => { page += pageSize; void refreshSafely(); };
get("withdraw").onclick = () => void transact(async (send, { escrow }) => {
  await send("Виведення SVC", () => escrow.withdraw());
});
get("connect").onclick = () => void connect(true);
wallet?.on("accountsChanged", () => void connect(false));
wallet?.on("chainChanged", () => void connect(false));
// Polling also updates the available actions when a deadline passes without a log.
setInterval(() => { if (session && !busy) void refreshSafely(); }, 5000);
void connect(false);
