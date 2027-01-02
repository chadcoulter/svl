"use components";
function __jcoEmbeddedRuntime$promiseWithResolvers() {
	if (Promise.withResolvers) return Promise.withResolvers();
	let resolve;
	let reject;
	return {
		promise: new Promise((res, rej) => {
			resolve = res;
			reject = rej;
		}),
		resolve,
		reject
	};
}
function __jcoEmbeddedRuntime$isPromiseLike(value) {
	return value !== null && (typeof value == "object" || typeof value == "function") && typeof value.then == "function";
}
const __jcoEmbeddedRuntime$debugLog = (...args) => {
	if (!globalThis?.process?.env?.JCO_DEBUG) return;
	console.debug(...args);
};
const __jcoEmbeddedRuntime$initializeTaskRegisters = () => ({});
function __jcoEmbeddedRuntime$validate(args) {
	if (!args) throw TypeError("args missing");
	if (args.taskID === void 0) throw TypeError("missing task ID");
	if (args.threadID === void 0) throw TypeError("missing thread ID");
	if (args.componentIdx === void 0) throw TypeError("missing component idx");
}
const __jcoEmbeddedRuntime$getCurrentTaskMeta = (registers, componentIdx) => {
	let value = componentIdx == null ? registers.current : registers[componentIdx];
	return value == null ? void 0 : { ...value };
};
const __jcoEmbeddedRuntime$setCurrentTaskMeta = (registers, args) => {
	__jcoEmbeddedRuntime$validate(args);
	let { taskID, threadID, componentIdx } = args;
	return registers.current = registers[componentIdx] = {
		taskID,
		threadID,
		componentIdx
	};
};
function __jcoEmbeddedRuntime$withCurrentTaskMeta(registers, args) {
	__jcoEmbeddedRuntime$debugLog("[_withGlobalCurrentThreadMeta()] args", args);
	__jcoEmbeddedRuntime$validate(args);
	if (!args.fn) throw TypeError("missing fn");
	let { taskID, threadID, componentIdx, fn } = args;
	let previous = registers[componentIdx] ?? null;
	let previousCurrent = registers.current ?? null;
	try {
		registers.current = registers[componentIdx] = {
			taskID,
			threadID,
			componentIdx
		};
		return fn();
	} catch (error) {
		__jcoEmbeddedRuntime$debugLog("error while executing sync callee/callback", {
			...args,
			err: error
		});
		throw error;
	} finally {
		registers[componentIdx] = previous;
		registers.current = previousCurrent;
	}
}
function __jcoEmbeddedRuntime$withCurrentTaskMetaAsync(registers, args) {
	__jcoEmbeddedRuntime$debugLog("[_withGlobalCurrentThreadMetaAsync()] args", args);
	__jcoEmbeddedRuntime$validate(args);
	if (!args.fn) throw TypeError("missing fn");
	let { taskID, threadID, componentIdx, fn } = args;
	let previous = registers[componentIdx] ?? null;
	let previousCurrent = registers.current ?? null;
	let result;
	try {
		registers.current = registers[componentIdx] = {
			taskID,
			threadID,
			componentIdx
		};
		result = fn();
	} catch (error) {
		__jcoEmbeddedRuntime$debugLog("error while executing sync callee/callback", {
			...args,
			err: error
		});
		registers[componentIdx] = previous;
		registers.current = previousCurrent;
		throw error;
	}
	if (!__jcoEmbeddedRuntime$isPromiseLike(result)) {
		registers[componentIdx] = previous;
		registers.current = previousCurrent;
		return result;
	}
	return (async () => {
		try {
			return await result;
		} catch (error) {
			__jcoEmbeddedRuntime$debugLog("error while executing async callee/callback", {
				...args,
				err: error
			});
			throw error;
		} finally {
			registers[componentIdx]?.threadID === threadID && registers[componentIdx]?.taskID === taskID && (registers[componentIdx] = null);
			registers.current?.threadID === threadID && registers.current?.taskID === taskID && (registers.current = null);
		}
	})();
}
const __jcoEmbeddedRuntime$clearCurrentTaskMeta = async (registers, args) => {
	__jcoEmbeddedRuntime$debugLog("[_clearCurrentTask()] args", args);
	__jcoEmbeddedRuntime$validate(args);
	let { taskID, threadID, componentIdx } = args;
	let meta = registers[componentIdx];
	if (!meta) throw Error(`missing current thread meta for component idx [${componentIdx}]`);
	if (meta.threadID !== threadID) throw Error(`thread ID [${meta.threadID}] != requested ID [${threadID}]`);
	if (meta.taskID !== taskID) throw Error(`task ID [${meta.taskID}] != requested ID [${taskID}]`);
	if (meta.componentIdx !== componentIdx) throw Error(`component idx [${meta.componentIdx}] != requested idx [${componentIdx}]`);
	registers[componentIdx] = null;
	registers.current?.threadID === threadID && registers.current?.taskID === taskID && (registers.current = null);
};
const __jcoEmbeddedRuntime$reportTrap = (context, err) => {
	let { storeTrap, RuntimeError } = context;
	if (storeTrap.onTrap === null || storeTrap.stopped) return;
	if (!(err instanceof RuntimeError) || storeTrap.trapsReported.has(err)) return;
	storeTrap.trapsReported.add(err);
	let trap = __jcoEmbeddedRuntime$normalizeCoreTrap(context.normalization, err);
	try {
		storeTrap.onTrap(trap);
	} catch (e) {
		queueMicrotask(() => {
			throw e;
		});
	}
};
function __jcoEmbeddedRuntime$isIdle(context) {
	if (context.storeTrap.error !== null) return !0;
	for (let [componentIdx, metas] of context.tasks) if (componentIdx !== -1 && metas.length > 0) return !1;
	return !0;
}
const __jcoEmbeddedRuntime$checkIdle = (context) => {
	context.checkCalls?.();
	let { idleWaiters } = context.storeAsyncState;
	if (idleWaiters.size === 0 || !__jcoEmbeddedRuntime$isIdle(context)) return;
	let waiters = [...idleWaiters];
	idleWaiters.clear();
	for (let resolve of waiters) resolve();
};
const __jcoEmbeddedRuntime$whenIdle = (context) => {
	if (__jcoEmbeddedRuntime$isIdle(context)) return Promise.resolve();
	return new Promise((resolve) => {
		context.storeAsyncState.idleWaiters.add(resolve);
	});
};
const __jcoEmbeddedRuntime$stopInstance = (context) => {
	let { storeTrap, storeAsyncState, asyncState, symbolDispose } = context;
	if (storeTrap.stopped) return;
	storeTrap.stopped = !0;
	let err = new context.RuntimeError("component instance has been stopped");
	storeTrap.error ??= err;
	clearTimeout(storeAsyncState.deadlockCheck);
	storeAsyncState.deadlockCheck = null;
	for (let state of asyncState.values()) state.markTrapped(err);
	for (let reject of storeTrap.stopWaiters) reject(err);
	storeTrap.stopWaiters.clear();
	let pending = [...context.tasks.values()].flat().map((meta) => meta.task);
	for (let task of pending) task.stop(err);
	for (let state of asyncState.values()) state.stop();
	let errors = [];
	for (let channels of context.channels) for (let i = 2, data = channels.data(); i < data.length; i += 2) {
		let channel = data[i];
		if (channel === void 0 || channel === context.RepTable.FREE) continue;
		try {
			channel.onInstanceStop?.();
		} catch (e) {
			errors.push(e);
		}
	}
	let resources = new Set();
	for (let { handles, captures } of storeTrap.resourceTables) for (let i = 2; i < handles.length; i += 2) {
		if (handles[i] & 1073741824 || !(handles[i + 1] >= __jcoEmbeddedRuntime$tableOwn)) continue;
		let resource = captures.get(handles[i + 1] - __jcoEmbeddedRuntime$tableOwn);
		resource !== void 0 && resources.add(resource);
	}
	for (let { captures } of storeTrap.resourceTables) captures.clear();
	storeTrap.resourceTables.length = 0;
	for (let resource of resources) {
		if (storeTrap.disposed.has(resource)) continue;
		try {
			resource[symbolDispose]?.();
		} catch (error) {
			errors.push(error);
		}
	}
	if (errors.length) throw AggregateError(errors, "failed to dispose stopped instance resources");
};
const __jcoEmbeddedRuntime$initializeInstanceFlags = () => new Map();
const __jcoEmbeddedRuntime$initializeStoreTrap = (onTrap = null) => ({
	error: null,
	stopped: !1,
	resourceTables: [],
	stopWaiters: new Set(),
	disposed: new WeakSet(),
	onTrap,
	trapsReported: new WeakSet()
});
const __jcoEmbeddedRuntime$initializeStoreAsyncState = () => ({
	deadlockCheck: null,
	pendingHostOperations: 0,
	idleWaiters: new Set()
});
const __jcoEmbeddedRuntime$initializeComponentAsyncStates = () => new Map();
const __jcoEmbeddedRuntime$initializeCoreTrapMessages = (messages) => new Map(Object.entries(messages));
function __jcoEmbeddedRuntime$normalizeCoreTrap(context, err) {
	let { RuntimeError, messages: trapMessages } = context;
	if (!(err instanceof RuntimeError)) return err;
	let message = trapMessages.get(err.message);
	message !== void 0 && (err.message = message);
	return err;
}
function __jcoEmbeddedRuntime$checkForDeadlock(context) {
	let { RuntimeError, storeAsyncState, storeTrap, asyncState } = context;
	if (storeAsyncState.deadlockCheck !== null || storeTrap.error !== null) return;
	storeAsyncState.deadlockCheck = setTimeout(() => {
		storeAsyncState.deadlockCheck = null;
		if (storeTrap.error !== null || storeAsyncState.pendingHostOperations > 0) return;
		let suspendedTasks = new Set();
		for (let state of asyncState.values()) {
			if (state.hasPendingSchedulerWork()) {
				state.runTickLoop();
				return;
			}
			for (let meta of state.suspendedTaskMetas()) suspendedTasks.add(meta.task);
		}
		let unresolvedRoots = new Set();
		for (let task of suspendedTasks) {
			let root = task.getRootTask();
			root.isResolvedState() || unresolvedRoots.add(root);
		}
		if (unresolvedRoots.size === 0) return;
		let err = new RuntimeError("wasm trap: deadlock detected: event loop cannot make further progress");
		err.deadlockDetail = {
			pendingHostOperations: storeAsyncState.pendingHostOperations,
			suspendedTasks: [...suspendedTasks].map((task) => ({
				taskID: task.id(),
				componentIdx: task.componentIdx(),
				state: task.taskState(),
				rootTaskID: task.getRootTask().id()
			})),
			unresolvedRootTaskIDs: [...unresolvedRoots].map((root) => root.id())
		};
		storeTrap.error = err;
		for (let root of unresolvedRoots) {
			root.setErrored(err);
			root.reject(err);
		}
		for (let task of suspendedTasks) if (!task.isResolvedState() && unresolvedRoots.has(task.getRootTask())) {
			task.setErrored(err);
			task.reject(err);
		}
		for (let state of asyncState.values()) state.markTrapped(err);
		for (let state of asyncState.values()) state.abandonLockWaiters();
		for (let state of asyncState.values()) state.abandonAdmissionWaiters();
		for (let state of asyncState.values()) state.runTickLoop();
	}, 0);
}
function __jcoEmbeddedRuntime$trackHostOperation(context, operation) {
	let { storeAsyncState, asyncState, symbolDispose, storeTrap } = context;
	if (storeTrap.stopped) throw storeTrap.error;
	let result = operation();
	if (!__jcoEmbeddedRuntime$isPromiseLike(result)) {
		if (storeTrap.stopped) throw storeTrap.error;
		return result;
	}
	storeAsyncState.pendingHostOperations++;
	let rejectStopped;
	let stopped = new Promise((_, reject) => {
		rejectStopped = reject;
	});
	storeTrap.stopWaiters.add(rejectStopped);
	storeTrap.stopped && rejectStopped(storeTrap.error);
	let tracked = Promise.race([result, stopped]).finally(() => {
		storeTrap.stopWaiters.delete(rejectStopped);
		storeAsyncState.pendingHostOperations--;
		if (storeAsyncState.pendingHostOperations < 0) throw Error("negative pending host operation count");
		for (let state of asyncState.values()) state.runTickLoop();
		__jcoEmbeddedRuntime$checkForDeadlock(context);
	});
	for (let sym of [Symbol.asyncDispose, symbolDispose]) typeof sym == "symbol" && typeof result[sym] == "function" && (tracked[sym] = () => result[sym]());
	return tracked;
}
function __jcoEmbeddedRuntime$checkMayLeave(context, componentIdx) {
	let { RuntimeError, instanceFlags } = context;
	if (instanceFlags.get(componentIdx)?.value !== 1) throw new RuntimeError("cannot leave component instance");
}
function __jcoEmbeddedRuntime$guardMayLeave(context, componentIdx, fn) {
	return function(...args) {
		__jcoEmbeddedRuntime$checkMayLeave(context, componentIdx);
		return fn.apply(this, args);
	};
}
function __jcoEmbeddedRuntime$recordTrap(context, componentIdx, err, convertsRangeErrors = !1) {
	let { RuntimeError, registers: currentTaskMeta } = context;
	convertsRangeErrors && err instanceof RangeError && (err = new RuntimeError("out of bounds memory access"));
	if (err instanceof RuntimeError) {
		let idx = componentIdx ?? currentTaskMeta.current?.componentIdx;
		idx != null && __jcoEmbeddedRuntime$getOrCreateAsyncState(context.lookup, idx).markTrapped(err);
	}
	return err;
}
function __jcoEmbeddedRuntime$guardTrap(context, componentIdx, fn, convertsRangeErrors = !1) {
	return function(...args) {
		try {
			return fn.apply(this, args);
		} catch (err) {
			throw __jcoEmbeddedRuntime$recordTrap(context, componentIdx, err, convertsRangeErrors);
		}
	};
}
function __jcoEmbeddedRuntime$getOrCreateAsyncState(context, componentIdx) {
	let { asyncState, ComponentAsyncState } = context;
	if (!asyncState.has(componentIdx)) {
		let newState = new ComponentAsyncState({ componentIdx });
		asyncState.set(componentIdx, newState);
	}
	return asyncState.get(componentIdx);
}
const __jcoEmbeddedRuntime$TICK_DONE = "done";
const __jcoEmbeddedRuntime$TICK_RESUMED = "resumed";
const __jcoEmbeddedRuntime$TICK_IDLE = "idle";
function __jcoEmbeddedRuntime$initializeComponentAsyncStateClass(context) {
	let { RuntimeError, RepTable, indexSpaces, instanceFlags, storeTrap, normalization, cannotEnter, deadlock, Waitable } = context;
	class ComponentAsyncState {
		static EVENT_HANDLER_EVENTS = ["backpressure-change"];
		static TickResult = {
			DONE: __jcoEmbeddedRuntime$TICK_DONE,
			RESUMED: __jcoEmbeddedRuntime$TICK_RESUMED,
			IDLE: __jcoEmbeddedRuntime$TICK_IDLE
		};
		#componentIdx;
		#callingAsyncImport = !1;
		#syncImportWait = __jcoEmbeddedRuntime$promiseWithResolvers();
		#lockHolderTaskID = null;
		#lockWaiters = [];
		#admissionQueue = [];
		#lockHandoffScheduled = !1;
		#pendingTaskStarts = 0;
		#suspendedThreadsByRef = new Map();
		#errored = null;
		#trapped = !1;
		#trapError = null;
		#backpressure = 0;
		#backpressureWaiters = 0n;
		#handlers = [];
		#nextHandlerID = 0n;
		#tickLoop = null;
		#onExclusiveReleaseHandlers = [];
		#mayLeave = !0;
		handles;
		subtasks;
		threads;
		constructor(args) {
			this.#componentIdx = args.componentIdx;
			this.handles = new RepTable({
				target: `component [${this.#componentIdx}] handles (waitable objects)`,
				space: __jcoEmbeddedRuntime$getHandleIndexSpace(indexSpaces, this.#componentIdx)
			});
			this.subtasks = new RepTable({ target: `component [${this.#componentIdx}] subtasks` });
			this.threads = new RepTable({ target: `component [${this.#componentIdx}] threads` });
		}
		componentIdx() {
			return this.#componentIdx;
		}
		get mayLeave() {
			let flags = instanceFlags.get(this.#componentIdx);
			return flags === void 0 ? this.#mayLeave : flags.value === 1;
		}
		set mayLeave(value) {
			if (typeof value != "boolean") throw TypeError("mayLeave must be a boolean");
			this.#mayLeave = value;
			let flags = instanceFlags.get(this.#componentIdx);
			flags !== void 0 && (flags.value = +!!value);
		}
		errored() {
			return this.#errored !== null;
		}
		setErrored(err) {
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#setErrored()] component errored", {
				err,
				componentIdx: this.#componentIdx
			});
			if (this.#errored) return;
			err ||= Object.assign(Error("error elswehere (see other component instance error)"), { componentIdx: this.#componentIdx });
			this.#errored = err;
		}
		markTrapped(err) {
			if (!(err instanceof RuntimeError)) return !1;
			let trap = __jcoEmbeddedRuntime$normalizeCoreTrap(normalization, err);
			this.#trapped = !0;
			this.#trapError === null && (this.#trapError = trap);
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#markTrapped()] component trapped", {
				err,
				componentIdx: this.#componentIdx
			});
			storeTrap.error === null && (storeTrap.error = trap);
			context.reportTrap?.(trap);
			context.checkIdle?.();
			return !0;
		}
		isTrapped() {
			return this.#trapped;
		}
		throwIfInterrupted() {
			if (storeTrap.stopped) throw storeTrap.error;
			if (this.#trapped) throw this.#trapError ?? new RuntimeError(cannotEnter);
		}
		throwIfTrapped() {
			if (storeTrap.stopped) throw storeTrap.error;
			if (this.#trapped) throw new RuntimeError(cannotEnter);
		}
		callingSyncImport(val) {
			if (val === void 0) return this.#callingAsyncImport;
			if (typeof val != "boolean") throw TypeError("invalid setting for async import");
			let prev = this.#callingAsyncImport;
			this.#callingAsyncImport = val;
			prev === !0 && this.#callingAsyncImport === !1 && this.#notifySyncImportEnd();
		}
		#notifySyncImportEnd() {
			let existing = this.#syncImportWait;
			this.#syncImportWait = __jcoEmbeddedRuntime$promiseWithResolvers();
			existing.resolve();
		}
		async waitForSyncImportCallEnd() {
			await this.#syncImportWait.promise;
		}
		setBackpressure(v) {
			this.#backpressure = v;
			for (let handler of this.#handlers.filter((handler) => handler.event === "backpressure-change")) handler.fn(v);
			return this.#backpressure;
		}
		getBackpressure() {
			return this.#backpressure;
		}
		incrementBackpressure() {
			let current = this.#backpressure;
			if (current < 0 || current > 2 ** 16) throw Error(`invalid current backpressure value [${current}]`);
			let newValue = this.getBackpressure() + 1;
			if (newValue >= 2 ** 16) throw Error(`invalid new backpressure value [${newValue}], overflow`);
			return this.setBackpressure(newValue);
		}
		decrementBackpressure() {
			let current = this.#backpressure;
			if (current < 0 || current > 2 ** 16) throw Error(`invalid current backpressure value [${current}]`);
			let newValue = current - 1;
			if (newValue < 0) throw new RuntimeError("backpressure counter underflow");
			return this.setBackpressure(newValue);
		}
		hasBackpressure() {
			return this.#backpressure > 0;
		}
		waitForBackpressure() {
			if (!this.hasBackpressure()) return Promise.resolve(null);
			this.addBackpressureWaiter();
			return new Promise((resolve) => {
				let pending = !0;
				let handlerID = this.registerHandler({
					event: "backpressure-change",
					fn: (bp) => {
						if (bp !== 0 || !pending) return;
						pending = !1;
						this.removeHandler({
							event: "backpressure-change",
							handlerID
						});
						this.removeBackpressureWaiter();
						resolve(null);
					}
				});
			});
		}
		registerHandler(args) {
			let { event, fn } = args;
			if (!event) throw Error("missing handler event");
			if (!fn) throw Error("missing handler fn");
			if (!ComponentAsyncState.EVENT_HANDLER_EVENTS.includes(event)) throw Error(`unrecognized event handler [${event}]`);
			let handlerID = this.#nextHandlerID++;
			this.#handlers.push({
				id: handlerID,
				fn,
				event
			});
			return handlerID;
		}
		removeHandler(args) {
			let { event, handlerID } = args;
			this.#handlers = this.#handlers.filter((handler) => handler.event !== event || handler.id !== handlerID);
		}
		getBackpressureWaiters() {
			return this.#backpressureWaiters;
		}
		addBackpressureWaiter() {
			this.#backpressureWaiters++;
		}
		removeBackpressureWaiter() {
			this.#backpressureWaiters--;
			if (this.#backpressureWaiters < 0) throw Error("unexepctedly negative number of backpressure waiters");
		}
		isExclusivelyLocked() {
			return this.#lockHolderTaskID !== null;
		}
		exclusivelyLockedBy(taskID) {
			return this.#lockHolderTaskID === taskID;
		}
		exclusiveLock(taskID) {
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#exclusiveLock()]", {
				holder: this.#lockHolderTaskID,
				requester: taskID,
				componentIdx: this.#componentIdx
			});
			if (taskID == null) throw Error("exclusive lock requires the acquiring task id");
			if (this.#lockHolderTaskID !== null) throw Error(`component [${this.#componentIdx}] exclusive lock held by task [${this.#lockHolderTaskID}], requested by [${taskID}]`);
			this.#lockHolderTaskID = taskID;
		}
		acquireExclusiveLock(taskID) {
			if (taskID == null) throw Error("exclusive lock requires the acquiring task id");
			if (this.#lockHolderTaskID === null) {
				this.#lockHolderTaskID = taskID;
				__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#acquireExclusiveLock()] acquired", {
					holder: taskID,
					componentIdx: this.#componentIdx
				});
				return;
			}
			if (this.#lockHolderTaskID === taskID) throw Error(`task [${taskID}] already holds the lock for component [${this.#componentIdx}]`);
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#acquireExclusiveLock()] waiting", {
				holder: this.#lockHolderTaskID,
				requester: taskID,
				componentIdx: this.#componentIdx,
				queued: this.#lockWaiters.length
			});
			return new Promise((resolve) => {
				this.#lockWaiters.push({
					taskID,
					resolve
				});
			});
		}
		takeAdmissionTicket(taskID) {
			let ticket = {
				taskID,
				...__jcoEmbeddedRuntime$promiseWithResolvers()
			};
			this.#admissionQueue.push(ticket);
			return ticket;
		}
		hasPendingAdmissions() {
			return this.#admissionQueue.length > 0;
		}
		waitForAdmissionTurn(ticket) {
			if (this.#admissionQueue[0] === ticket) return;
			return ticket.promise;
		}
		releaseAdmissionTicket(ticket) {
			let idx = this.#admissionQueue.indexOf(ticket);
			if (idx === -1) return;
			this.#admissionQueue.splice(idx, 1);
			idx === 0 && this.#admissionQueue.length > 0 && this.#admissionQueue[0].resolve();
		}
		abandonAdmissionWaiters() {
			let tickets = this.#admissionQueue.splice(0);
			for (let ticket of tickets) ticket.resolve();
		}
		abandonLockWaiters() {
			let waiters = this.#lockWaiters.splice(0);
			for (let waiter of waiters) waiter.resolve();
		}
		cancelExclusiveLockWaiter(taskID) {
			let idx = this.#lockWaiters.findIndex((waiter) => waiter.taskID === taskID);
			if (idx === -1) return !1;
			let [waiter] = this.#lockWaiters.splice(idx, 1);
			waiter.resolve();
			return !0;
		}
		exclusiveRelease(taskID) {
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#exclusiveRelease()] args", {
				holder: this.#lockHolderTaskID,
				releaser: taskID,
				componentIdx: this.#componentIdx
			});
			if (this.#lockHolderTaskID !== taskID) {
				__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#exclusiveRelease()] ignoring foreign release", {
					holder: this.#lockHolderTaskID,
					releaser: taskID,
					componentIdx: this.#componentIdx
				});
				return !1;
			}
			this.#lockHolderTaskID = null;
			this.#onExclusiveReleaseHandlers = this.#onExclusiveReleaseHandlers.filter((v) => !!v);
			for (let [idx, f] of this.#onExclusiveReleaseHandlers.entries()) try {
				this.#onExclusiveReleaseHandlers[idx] = null;
				f();
			} catch (err) {
				__jcoEmbeddedRuntime$debugLog("error while executing handler for next exclusive release", err);
				throw err;
			}
			this.#scheduleLockHandoff();
			return !0;
		}
		#scheduleLockHandoff() {
			if (this.#lockHandoffScheduled || this.#lockWaiters.length === 0) return;
			this.#lockHandoffScheduled = !0;
			queueMicrotask(() => {
				this.#lockHandoffScheduled = !1;
				if (this.#lockHolderTaskID !== null) return;
				let next = this.#lockWaiters.shift();
				if (!next) return;
				this.#lockHolderTaskID = next.taskID;
				next.resolve();
			});
		}
		onNextExclusiveRelease(fn) {
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#()onNextExclusiveRelease] registering");
			this.#onExclusiveReleaseHandlers.push(fn);
		}
		async waitForExclusiveRelease() {
			for (; this.isExclusivelyLocked();) await new Promise((resolve) => this.onNextExclusiveRelease(resolve));
		}
		#getSuspendedTaskMeta(taskID) {
			let metas = [...this.#suspendedThreadsByRef.values()].filter((meta) => meta.thread.taskID() === taskID);
			return metas.find((meta) => meta.cancellable && this.suspendedThreadReady(meta.thread)) ?? metas[0];
		}
		suspendTask(args) {
			let { task, ...opts } = args;
			task.endFirstSlice();
			return this.suspendThread({
				thread: task.defaultThread(),
				...opts
			});
		}
		resumeTaskByID(taskID) {
			let meta = this.#getSuspendedTaskMeta(taskID);
			return meta ? this.resumeThread(meta.thread) : !1;
		}
		suspendedTaskReady(taskID) {
			let meta = this.#getSuspendedTaskMeta(taskID);
			return meta ? this.suspendedThreadReady(meta.thread) : !1;
		}
		suspendedTaskCancellable(taskID) {
			return !!this.#getSuspendedTaskMeta(taskID)?.cancellable;
		}
		isTaskSuspended(taskID) {
			return !!this.#getSuspendedTaskMeta(taskID);
		}
		*suspendedTaskMetas() {
			for (let meta of this.#suspendedThreadsByRef.values()) yield {
				...meta,
				task: meta.thread.task()
			};
		}
		#removeSuspendedThreadMeta(thread) {
			let meta = this.#suspendedThreadsByRef.get(thread);
			this.#suspendedThreadsByRef.delete(thread);
			return meta;
		}
		suspendThread(args) {
			let { thread, readyFn, cancellable, onResume, suspended = !1 } = args;
			__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#suspendThread()]", {
				threadID: thread.id(),
				taskID: thread.taskID(),
				componentIdx: this.#componentIdx
			});
			if (thread.componentIdx() !== this.#componentIdx) throw Error("assert: thread component idx should match async state");
			if (this.#suspendedThreadsByRef.has(thread)) throw Error(`thread [${thread.id()}] already suspended`);
			let promise;
			let resume;
			if (onResume) resume = () => onResume(!thread.isCancelled() && !thread.isRejected() && !this.isTrapped());
			else {
				let resolvers = __jcoEmbeddedRuntime$promiseWithResolvers();
				promise = resolvers.promise;
				resume = () => resolvers.resolve(!thread.isCancelled() && !thread.isRejected() && !this.isTrapped());
			}
			if (storeTrap.stopped) {
				this.markTrapped(storeTrap.error);
				resume();
				return promise;
			}
			this.#suspendedThreadsByRef.set(thread, {
				thread,
				cancellable,
				readyFn,
				resume,
				suspended
			});
			thread.notifyProgress();
			this.runTickLoop();
			__jcoEmbeddedRuntime$checkForDeadlock(deadlock);
			return promise;
		}
		resumeThread(thread) {
			let meta = this.#removeSuspendedThreadMeta(thread);
			if (!meta) return !1;
			meta.resume();
			return !0;
		}
		markThreadReady(thread) {
			let meta = this.#suspendedThreadsByRef.get(thread);
			if (!meta || !meta.suspended) return !1;
			meta.suspended = !1;
			meta.readyFn = () => !0;
			this.runTickLoop();
			return !0;
		}
		isThreadSuspended(thread) {
			return this.#suspendedThreadsByRef.get(thread)?.suspended ?? !1;
		}
		isThreadReady(thread) {
			let meta = this.#suspendedThreadsByRef.get(thread);
			return !!meta && !meta.suspended && (meta.thread.isRejected() || meta.readyFn());
		}
		suspendedThreadReady(thread) {
			let meta = this.#suspendedThreadsByRef.get(thread);
			if (!meta) return !1;
			if (!meta.readyFn) throw Error(`suspended thread [${thread.id()}] is missing a readiness function`);
			if (this.isTrapped() || meta.thread.isRejected()) return !0;
			if (!meta.readyFn()) return !1;
			let task = meta.thread.task();
			return !task.needsExclusiveLock() || !this.isExclusivelyLocked() || this.exclusivelyLockedBy(task.id());
		}
		addPendingTaskStart() {
			this.#pendingTaskStarts++;
		}
		removePendingTaskStart() {
			this.#pendingTaskStarts--;
		}
		hasPendingSchedulerWork() {
			if (this.#pendingTaskStarts > 0) return !0;
			if (this.#lockHandoffScheduled) return !0;
			for (let meta of this.#suspendedThreadsByRef.values()) if (this.suspendedThreadReady(meta.thread)) return !0;
			return !1;
		}
		stop() {
			this.#tickLoop !== null && clearTimeout(this.#tickLoop);
			this.#tickLoop = null;
			this.abandonLockWaiters();
			this.abandonAdmissionWaiters();
			for (let thread of [...this.#suspendedThreadsByRef.keys()]) this.resumeThread(thread);
		}
		runTickLoop() {
			if (storeTrap.stopped || this.#tickLoop !== null) return;
			let run = () => {
				if (storeTrap.stopped) {
					this.#tickLoop = null;
					return;
				}
				let result = this.tick();
				if (storeTrap.stopped || result === __jcoEmbeddedRuntime$TICK_DONE) {
					this.#tickLoop = null;
					return;
				}
				result === __jcoEmbeddedRuntime$TICK_IDLE && __jcoEmbeddedRuntime$checkForDeadlock(deadlock);
				let delay = result === __jcoEmbeddedRuntime$TICK_RESUMED ? 0 : 10;
				this.#tickLoop = setTimeout(run, delay);
			};
			this.#tickLoop = setTimeout(run, 10);
		}
		tick() {
			for (let [thread, meta] of this.#suspendedThreadsByRef) {
				if (!meta || !meta.readyFn) throw Error(`missing/invalid thread meta despite thread [${thread.id()}] being present`);
				if (this.isTrapped() || meta.thread.isRejected()) {
					__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#tick()] detected thread rejection, leaving early", { meta });
					this.resumeThread(thread);
					return __jcoEmbeddedRuntime$TICK_RESUMED;
				}
				if (!this.suspendedThreadReady(thread)) continue;
				__jcoEmbeddedRuntime$debugLog("[ComponentAsyncState#tick()] resuming thread via tick", {
					threadID: thread.id(),
					componentIdx: this.#componentIdx
				});
				this.resumeThread(thread);
				return __jcoEmbeddedRuntime$TICK_RESUMED;
			}
			return this.#suspendedThreadsByRef.size > 0 ? __jcoEmbeddedRuntime$TICK_IDLE : __jcoEmbeddedRuntime$TICK_DONE;
		}
		createWaitable(args) {
			return new Waitable({ target: args?.target });
		}
	}
	return ComponentAsyncState;
}
const __jcoEmbeddedRuntime$postReturnTrap = (context, componentIdx, error) => {
	let trap;
	if (error instanceof context.RuntimeError) trap = error;
	else {
		let message = /call stack|stack overflow|too much recursion/i.test(error?.message ?? "") ? context.stackOverflow : context.uncaughtException;
		trap = new context.RuntimeError(message, { cause: error });
	}
	__jcoEmbeddedRuntime$getOrCreateAsyncState(context.lookup, componentIdx).markTrapped(trap);
	return trap;
};
function __jcoEmbeddedRuntime$getCurrentTask(_context, componentIdx, taskID) {
	if (componentIdx == null) throw Error("missing component idx");
	let taskMetas = _context.tasks.get(componentIdx);
	if (taskMetas === void 0 || taskMetas.length === 0) return;
	if (taskID) return taskMetas.find((meta) => meta.task.id() === taskID);
	let current = _context.registers[componentIdx];
	if (current && current.taskID !== void 0) {
		let currentMeta = taskMetas.find((meta) => meta.task.id() === current.taskID);
		if (currentMeta) return currentMeta;
	}
	let taskMeta = taskMetas[taskMetas.length - 1];
	if (!taskMeta || !taskMeta.task) return;
	return taskMeta;
}
function __jcoEmbeddedRuntime$createNewCurrentImplicitThread(_context, args) {
	__jcoEmbeddedRuntime$debugLog("[createNewCurrentImplicitThread()] args", args);
	let { componentIdx, isAsync, isManualAsync, preserveFutureResult, entryFnName, callbackFnName, getCallbackFn, stringEncoding, errHandling, getCalleeParamsFn, resultPtr, callingWasmExport } = args;
	if (componentIdx == null) throw Error("missing/invalid component instance index while starting task");
	let taskMetas = _context.tasks.get(componentIdx);
	let callbackFn = getCallbackFn ? getCallbackFn() : null;
	let newTask = new _context.AsyncTask({
		componentIdx,
		isAsync,
		isManualAsync,
		preserveFutureResult,
		entryFnName,
		callbackFn,
		callbackFnName,
		stringEncoding,
		getCalleeParamsFn,
		resultPtr,
		errHandling,
		callingWasmExport
	});
	let thread = newTask.addThread(new _context.AsyncThread({
		componentIdx,
		task: newTask
	}));
	let newTaskID = newTask.id();
	let newTaskMeta = {
		id: newTaskID,
		componentIdx,
		task: newTask
	};
	_context.taskIds.push(newTaskID);
	_context.componentIdxs.push(componentIdx);
	if (taskMetas) taskMetas.push(newTaskMeta);
	else {
		taskMetas = [newTaskMeta];
		_context.tasks.set(componentIdx, [newTaskMeta]);
	}
	return {
		task: newTask,
		taskID: newTaskID,
		thread,
		threadID: thread.id()
	};
}
function __jcoEmbeddedRuntime$clearCurrentThread(_context, componentIdx, taskID, options = {}) {
	__jcoEmbeddedRuntime$debugLog("[clearCurrentThread()] args", {
		componentIdx,
		taskID
	});
	if (componentIdx == null) throw Error("missing/invalid component instance index while ending current task");
	let tasks = _context.tasks.get(componentIdx);
	if (!tasks || !Array.isArray(tasks)) throw Error("missing/invalid tasks for component instance while ending task");
	if (tasks.length == 0) throw Error(`no current tasks for component instance [${componentIdx}] while ending task`);
	let taskIdx = taskID === void 0 ? tasks.length - 1 : tasks.findIndex((meta) => meta.id === taskID);
	if (taskIdx === -1) return;
	let taskMeta = tasks[taskIdx];
	if (!options.preserveTask) {
		tasks.splice(taskIdx, 1);
		_context.checkIdle?.();
	}
	let globalTaskIdx = _context.taskIds.lastIndexOf(taskMeta.id);
	if (globalTaskIdx !== -1) {
		_context.taskIds.splice(globalTaskIdx, 1);
		_context.componentIdxs.splice(globalTaskIdx, 1);
	}
	return taskMeta.task;
}
const __jcoEmbeddedRuntime$RESOURCE_TABLE_FLAG = 1 << 30;
const __jcoEmbeddedRuntime$RESOURCE_TABLE_OWN = 2 ** 32;
const __jcoEmbeddedRuntime$tableOwn = __jcoEmbeddedRuntime$RESOURCE_TABLE_OWN;
const __jcoEmbeddedRuntime$initializeHandleIndexSpaces = () => new Map();
const __jcoEmbeddedRuntime$initializeHandleTables = () => [];
const __jcoEmbeddedRuntime$initializeCurrentBorrows = () => ({ borrows: [] });
const __jcoEmbeddedRuntime$initializeResourceScopeCounter = () => ({ value: 0 });
const __jcoEmbeddedRuntime$initializeResourceScopeTasks = () => new Map();
const __jcoEmbeddedRuntime$getHandleIndexSpace = (spaces, key) => {
	let space = spaces.get(key);
	if (space === void 0) {
		space = {
			next: 1,
			free: [],
			alloc() {
				return this.free.length > 0 ? this.free.pop() : this.next++;
			},
			release(index) {
				this.free.push(index);
			}
		};
		spaces.set(key, space);
	}
	return space;
};
const __jcoEmbeddedRuntime$tableCreateOwn = (spaces, table, rep) => {
	rep >>>= 0;
	table._createdReps.add(rep);
	let handle = __jcoEmbeddedRuntime$getHandleIndexSpace(spaces, table._componentIdx ?? table).alloc();
	table[handle << 1] = 0;
	table[(handle << 1) + 1] = rep + __jcoEmbeddedRuntime$RESOURCE_TABLE_OWN;
	return handle;
};
const __jcoEmbeddedRuntime$tableRemove = (context, table, handle) => {
	let scope = table[handle << 1];
	let value = table[(handle << 1) + 1];
	let own = value >= __jcoEmbeddedRuntime$RESOURCE_TABLE_OWN;
	let rep = own ? value - __jcoEmbeddedRuntime$RESOURCE_TABLE_OWN : value;
	if (value === void 0 || scope & __jcoEmbeddedRuntime$RESOURCE_TABLE_FLAG) throw new context.RuntimeError("unknown handle index " + handle);
	if (own && scope !== 0) throw new context.RuntimeError("cannot remove owned resource while borrowed");
	let borrowTask = own ? void 0 : context.scopeTasks.get(scope);
	table[handle << 1] = __jcoEmbeddedRuntime$RESOURCE_TABLE_FLAG;
	table[(handle << 1) + 1] = 0;
	__jcoEmbeddedRuntime$getHandleIndexSpace(context.indexSpaces, table._componentIdx ?? table).release(handle);
	borrowTask?.removeBorrowedHandle();
	return {
		rep,
		scope,
		own
	};
};
const __jcoEmbeddedRuntime$callDestructor = (context, { componentIdx, dtor, rep }) => {
	if (context.storeTrap.stopped) return;
	let { task, threadID } = __jcoEmbeddedRuntime$createNewCurrentImplicitThread(context.creation, {
		componentIdx,
		isAsync: !1,
		callingWasmExport: !0,
		entryFnName: "<resource-drop>"
	});
	task.enterSync();
	return __jcoEmbeddedRuntime$withCurrentTaskMeta(context.registers, {
		taskID: task.id(),
		threadID,
		componentIdx,
		fn: () => {
			try {
				let result = dtor(rep);
				task.resolve([]);
				task.exit();
				return result;
			} catch (error) {
				if (!task.isResolvedState()) {
					task.setErrored(error);
					task.reject(error);
				}
				task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
				throw error;
			}
		}
	});
};
const __jcoEmbeddedRuntime$isInt8 = (value) => typeof value == "number" && value === value << 24 >> 24;
const __jcoEmbeddedRuntime$isUint8 = (value) => typeof value == "number" && value === (value & 255);
const __jcoEmbeddedRuntime$isInt16 = (value) => typeof value == "number" && value === value << 16 >> 16;
const __jcoEmbeddedRuntime$isUint16 = (value) => typeof value == "number" && value === (value & 65535);
const __jcoEmbeddedRuntime$isInt32 = (value) => typeof value == "number" && value === (value | 0);
const __jcoEmbeddedRuntime$isUint32 = (value) => typeof value == "number" && value === value >>> 0;
const __jcoEmbeddedRuntime$isInt64 = (value) => typeof value == "bigint" && value === BigInt.asIntN(64, value);
const __jcoEmbeddedRuntime$isUint64 = (value) => typeof value == "bigint" && value === BigInt.asUintN(64, value);
function __jcoEmbeddedRuntime$invalidNumericPrimitive(type, value) {
	throw TypeError(`invalid ${type} value [${value}]`);
}
const __jcoEmbeddedRuntime$initializeBitcast64 = () => {
	let i64 = new BigInt64Array(1);
	return {
		i64,
		f64: new Float64Array(i64.buffer)
	};
};
const __jcoEmbeddedRuntime$f64ToI64 = (context, value) => {
	context.f64[0] = value;
	return context.i64[0];
};
const __jcoEmbeddedRuntime$toUint8 = (context, value) => {
	context.strict && !__jcoEmbeddedRuntime$isUint8(value) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u8", value);
	return value & 255;
};
const __jcoEmbeddedRuntime$toUint16 = (context, value) => {
	context.strict && !__jcoEmbeddedRuntime$isUint16(value) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u16", value);
	return value & 65535;
};
const __jcoEmbeddedRuntime$toUint32 = (context, value) => {
	context.strict && !__jcoEmbeddedRuntime$isUint32(value) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u32", value);
	return value >>> 0;
};
const __jcoEmbeddedRuntime$toInt64 = (context, value) => {
	let converted = BigInt(value);
	context.strict && !__jcoEmbeddedRuntime$isInt64(converted) && __jcoEmbeddedRuntime$invalidNumericPrimitive("s64", converted);
	return BigInt.asIntN(64, converted);
};
const __jcoEmbeddedRuntime$toUint64 = (context, value) => {
	let converted = BigInt(value);
	context.strict && !__jcoEmbeddedRuntime$isUint64(converted) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u64", converted);
	return BigInt.asUintN(64, converted);
};
const __jcoEmbeddedRuntime$isValidNumericPrimitive = (type, value) => {
	switch (type) {
		case "bool": return value === 0 || value === 1;
		case "s8": return __jcoEmbeddedRuntime$isInt8(value);
		case "u8": return __jcoEmbeddedRuntime$isUint8(value);
		case "s16": return __jcoEmbeddedRuntime$isInt16(value);
		case "u16": return __jcoEmbeddedRuntime$isUint16(value);
		case "s32": return __jcoEmbeddedRuntime$isInt32(value);
		case "u32": return __jcoEmbeddedRuntime$isUint32(value);
		case "s64": return __jcoEmbeddedRuntime$isInt64(value);
		case "u64": return __jcoEmbeddedRuntime$isUint64(value);
		case "f32":
		case "f64": return typeof value == "number";
		default: return !1;
	}
};
const __jcoEmbeddedRuntime$requireValidNumericPrimitive = (type, value) => {
	__jcoEmbeddedRuntime$isValidNumericPrimitive(type, value) || __jcoEmbeddedRuntime$invalidNumericPrimitive(type, value);
	return !0;
};
function __jcoEmbeddedRuntime$getCurrentThread(context, componentIdx, threadID, taskID) {
	if (componentIdx === -1 || threadID == null || threadID === 0) return;
	let thread = __jcoEmbeddedRuntime$getOrCreateAsyncState(context.lookup, componentIdx).threads.get(threadID);
	if (!thread || taskID !== void 0 && thread.taskID() !== taskID) return;
	return {
		id: threadID,
		componentIdx,
		taskID: thread.taskID(),
		task: thread.task(),
		thread
	};
}
const __jcoEmbeddedRuntime$emptyFunc = () => {};
const __jcoEmbeddedRuntime$initializeDataViewCache = () => ({ view: new DataView(new ArrayBuffer(0)) });
const __jcoEmbeddedRuntime$dataView = (context, memory) => context.view.buffer === memory.buffer ? context.view : context.view = new DataView(memory.buffer);
function __jcoEmbeddedRuntime$requireString(value) {
	if (typeof value != "string") throw TypeError("expected a string, received [" + typeof value + "]");
	return value;
}
function __jcoEmbeddedRuntime$utf8Size(s) {
	let len = 0;
	let codepoints = 0;
	for (let i = 0; i < s.length; i++) {
		let ch = s.charCodeAt(i);
		codepoints++;
		if (ch < 128) len += 1;
		else if (ch < 2048) len += 2;
		else if (ch >= 55296 && ch <= 56319 && i + 1 < s.length && (s.charCodeAt(i + 1) & 64512) == 56320) {
			len += 4;
			i++;
		} else len += 3;
	}
	return {
		len,
		codepoints
	};
}
const __jcoEmbeddedRuntime$initializeUtf8Decoder = () => new TextDecoder("utf-8", {
	fatal: !0,
	ignoreBOM: !0
});
const __jcoEmbeddedRuntime$initializeUtf16Decoder = () => new TextDecoder("utf-16", {
	fatal: !0,
	ignoreBOM: !0
});
const __jcoEmbeddedRuntime$initializeUtf8Encoder = () => new TextEncoder();
const __jcoEmbeddedRuntime$initializeUtf16Encoding = () => ({ littleEndian: new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 });
function __jcoEmbeddedRuntime$writeUtf16(context, str, ptr, memory) {
	let len = str.length;
	let out = new Uint16Array(memory.buffer, ptr, len);
	let put = context.littleEndian ? (i, ch) => {
		out[i] = ch;
	} : (i, ch) => {
		out[i] = (ch & 255) << 8 | ch >>> 8;
	};
	for (let i = 0; i < len; i++) {
		let ch = str.charCodeAt(i);
		if ((ch & 63488) == 55296) {
			if (ch < 56320 && i + 1 < len && (str.charCodeAt(i + 1) & 64512) == 56320) {
				put(i++, ch);
				ch = str.charCodeAt(i);
			} else ch = 65533;
		}
		put(i, ch);
	}
	return {
		ptr,
		len,
		codepoints: [...str].length
	};
}
function __jcoEmbeddedRuntime$writeUtf8(encoder, s, ptr, len, codepoints, memory) {
	let { read, written } = encoder.encodeInto(s, new Uint8Array(memory.buffer, ptr, len));
	if (read !== s.length || written !== len) throw Error("failed to encode whole string");
	return {
		ptr,
		len,
		codepoints
	};
}
const __jcoEmbeddedRuntime$utf16Encode = (context, value, realloc, memory) => {
	let str = __jcoEmbeddedRuntime$requireString(value);
	return __jcoEmbeddedRuntime$writeUtf16(context, str, realloc(0, 0, 2, str.length * 2), memory);
};
const __jcoEmbeddedRuntime$utf8Encode = (encoder, value, realloc, memory) => {
	let s = __jcoEmbeddedRuntime$requireString(value);
	if (s.length === 0) return {
		ptr: 1,
		len: 0
	};
	let { len, codepoints } = __jcoEmbeddedRuntime$utf8Size(s);
	return __jcoEmbeddedRuntime$writeUtf8(encoder, s, realloc(0, 0, 1, len), len, codepoints, memory);
};
const __jcoEmbeddedRuntime$compactUtf16Decode = (decoder, memory, ptr, taggedLength) => {
	ptr >>>= 0;
	taggedLength >>>= 0;
	if (ptr % 2 != 0) throw RangeError("unaligned compact UTF-16 string");
	if (taggedLength & 2147483648) return decoder.decode(new Uint8Array(memory.buffer, ptr, (taggedLength & 2147483647) * 2));
	let bytes = new Uint8Array(memory.buffer, ptr, taggedLength);
	let value = "";
	for (let i = 0; i < bytes.length; i += 32768) value += String.fromCharCode(...bytes.subarray(i, i + 32768));
	return value;
};
const __jcoEmbeddedRuntime$compactUtf16Encode = (context, value, realloc, memory) => {
	if (typeof value != "string") throw TypeError("expected a string");
	if (value.length >= 2147483648) throw RangeError("compact UTF-16 string is too long");
	for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) > 255) {
		let encoded = __jcoEmbeddedRuntime$utf16Encode(context, value, realloc, memory);
		return {
			...encoded,
			len: (encoded.len | 2147483648) >>> 0
		};
	}
	let ptr = realloc(0, 0, 2, value.length) >>> 0;
	if (ptr % 2 != 0) throw RangeError("unaligned compact UTF-16 allocation");
	let bytes = new Uint8Array(memory.buffer, ptr, value.length);
	for (let i = 0; i < value.length; i++) bytes[i] = value.charCodeAt(i);
	return {
		ptr,
		len: value.length
	};
};
function __jcoEmbeddedRuntime$initializeRepTableClass(context) {
	let { RuntimeError } = context;
	let free = Symbol("RepTable.free");
	class RepTable {
		static FREE = free;
		#data = [0, null];
		#size = 0;
		target;
		#space = null;
		constructor(args) {
			this.target = args?.target;
			this.#space = args?.space ?? null;
		}
		data() {
			return this.#data;
		}
		insert(val) {
			if (this.#space !== null) {
				let rep = this.#space.alloc();
				this.#data[rep << 1] = val;
				this.#data[(rep << 1) + 1] = null;
				this.#size += 1;
				return rep;
			}
			__jcoEmbeddedRuntime$debugLog("[RepTable#insert()] args", {
				val,
				target: this.target
			});
			let freeIdx = this.#data[0];
			if (freeIdx === 0) {
				this.#data.push(val);
				this.#data.push(null);
				let rep = (this.#data.length >> 1) - 1;
				__jcoEmbeddedRuntime$debugLog("[RepTable#insert()] inserted", {
					val,
					target: this.target,
					rep
				});
				this.#size += 1;
				return rep;
			}
			let placementIdx = freeIdx << 1;
			if (this.#data[placementIdx] !== free) throw Error("corrupt rep table freelist: head does not point at a freed slot");
			this.#data[0] = this.#data[placementIdx + 1];
			this.#data[placementIdx] = val;
			this.#data[placementIdx + 1] = null;
			__jcoEmbeddedRuntime$debugLog("[RepTable#insert()] inserted", {
				val,
				target: this.target,
				rep: freeIdx
			});
			this.#size += 1;
			return freeIdx;
		}
		get(rep) {
			__jcoEmbeddedRuntime$debugLog("[RepTable#get()] args", {
				rep,
				target: this.target
			});
			if (rep === 0) throw new RuntimeError("invalid resource rep during get, (cannot be 0)");
			let baseIdx = rep << 1;
			let val = this.#data[baseIdx];
			if (val === free) return;
			return val;
		}
		contains(rep) {
			__jcoEmbeddedRuntime$debugLog("[RepTable#contains()] args", {
				rep,
				target: this.target
			});
			if (rep === 0) throw Error("invalid resource rep during contains, (cannot be 0)");
			let baseIdx = rep << 1;
			let val = this.#data[baseIdx];
			return val !== free && !!val;
		}
		remove(rep) {
			__jcoEmbeddedRuntime$debugLog("[RepTable#remove()] args", {
				rep,
				target: this.target
			});
			if (rep === 0) throw Error("invalid resource rep during remove, (cannot be 0)");
			if (this.#space !== null) {
				let baseIdx = rep << 1;
				let val = this.#data[baseIdx];
				if (val === void 0 || val === free) throw new RuntimeError(`unknown handle index ${rep}`);
				this.#data[baseIdx] = free;
				this.#data[baseIdx + 1] = null;
				--this.#size;
				this.#space.release(rep);
				return val;
			}
			if (this.#data.length === 2) throw Error("invalid");
			let baseIdx = rep << 1;
			if (baseIdx >= this.#data.length) throw Error(`invalid rep [${rep}] during remove, out of range`);
			let val = this.#data[baseIdx];
			if (val === free) throw new RuntimeError(`double removal of rep [${rep}] (already freed)`);
			this.#data[baseIdx] = free;
			this.#data[baseIdx + 1] = this.#data[0];
			this.#data[0] = rep;
			--this.#size;
			return val;
		}
		size() {
			return this.#size;
		}
		clear() {
			__jcoEmbeddedRuntime$debugLog("[RepTable#clear()] args", { target: this.target });
			if (this.#space) for (let rep = 1; rep < this.#data.length / 2; rep++) this.#data[(rep << 1) + 1] === null && this.#data[rep << 1] !== free && this.#space.release(rep);
			this.#size = 0;
			this.#data = [0, null];
		}
	}
	return RepTable;
}
const __jcoEmbeddedRuntime$initializeAsyncDeterminism = (mode) => mode;
const __jcoEmbeddedRuntime$initializeRuntimeErrorConstructor = (platform) => platform.RuntimeError;
const __jcoEmbeddedRuntime$initializeComponentErrorClass = () => {
	class ComponentError extends Error {
		constructor(value) {
			let enumerable = typeof value != "string";
			super(enumerable ? `${String(value)} (see error.payload)` : value);
			Object.defineProperty(this, "payload", {
				value,
				enumerable
			});
		}
	}
	return ComponentError;
};
const __jcoEmbeddedRuntime$initializeSymbolCabiDispose = () => Symbol.for("cabiDispose");
const __jcoEmbeddedRuntime$initializeSymbolResourceHandle = () => Symbol("handle");
const __jcoEmbeddedRuntime$initializeSymbolResourceRep = () => Symbol.for("cabiRep");
const __jcoEmbeddedRuntime$initializeSymbolDispose = () => Symbol.dispose || Symbol.for("dispose");
const __jcoEmbeddedRuntime$initializeEndianness = () => new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const __jcoEmbeddedRuntime$initializeHasOwnProperty = () => Object.prototype.hasOwnProperty;
const __jcoEmbeddedRuntime$initializeAsyncEventCodes = () => ({
	NONE: 0,
	SUBTASK: 1,
	STREAM_READ: 2,
	STREAM_WRITE: 3,
	FUTURE_READ: 4,
	FUTURE_WRITE: 5,
	TASK_CANCELLED: 6
});
const __jcoEmbeddedRuntime$initializeComponentMemoryMap = () => new Map();
const __jcoEmbeddedRuntime$initializeFileCompileCache = (nodejsCompat) => ({
	node: !!(nodejsCompat && globalThis.process?.versions?.node),
	fs: void 0
});
const __jcoEmbeddedRuntime$coinFlip = () => Math.random() > .5;
async function __jcoEmbeddedRuntime$fetchWithNode(context, url) {
	if (context.fileCache.node) {
		context.fileCache.fs = context.fileCache.fs || await import("node:fs/promises");
		return context.WebAssembly.compile(await context.fileCache.fs.readFile(url));
	}
	return fetch(url).then(context.WebAssembly.compileStreaming);
}
const __jcoEmbeddedRuntime$fetchCompile = (context, url) => context.nodejsCompat ? __jcoEmbeddedRuntime$fetchWithNode(context, url) : fetch(url).then(context.WebAssembly.compileStreaming);
const __jcoEmbeddedRuntime$clampGuest = (value, min, max) => {
	if (value < min || value > max) throw TypeError(`must be between ${min} and ${max}`);
	return value;
};
const __jcoEmbeddedRuntime$getErrorPayload = (hasOwnProperty, error) => {
	if (error && hasOwnProperty.call(error, "payload")) return error.payload;
	if (error instanceof Error) throw error;
	return error;
};
const __jcoEmbeddedRuntime$finalizationRegistryCreate = (cleanup) => {
	if (typeof FinalizationRegistry > "u") return { register() {}, unregister() {} };
	return new FinalizationRegistry(cleanup);
};
const __jcoEmbeddedRuntime$disposeHostValue = (disposeSymbol, value, disposeFn) => {
	if (!disposeFn) {
		if (value === null || typeof value != "object" && typeof value != "function") return;
		let disposable = value;
		if (typeof Symbol.asyncDispose == "symbol" && typeof disposable[Symbol.asyncDispose] == "function") disposeFn = disposable[Symbol.asyncDispose];
		else if (typeof disposable[disposeSymbol] == "function") disposeFn = disposable[disposeSymbol];
		else return;
	}
	let dispose = disposeFn;
	let report = (error) => console.error("[jco] error while disposing discarded host value", error);
	queueMicrotask(() => {
		try {
			let result = dispose.call(value);
			result && typeof result.then == "function" && result.then(void 0, report);
		} catch (error) {
			report(error);
		}
	});
};
const __jcoEmbeddedRuntime$throwInvalidBool = () => {
	throw TypeError("invalid variant discriminant for bool");
};
function __jcoEmbeddedRuntime$lookupMemories(map, args) {
	let { componentIdx } = args ?? {};
	if (args.componentIdx === void 0) throw TypeError("missing component idx");
	let metas = map.get(componentIdx);
	if (!metas) return [];
	return args.memoryIdx === void 0 ? Object.values(metas) : metas[args.memoryIdx]?.memory;
}
function __jcoEmbeddedRuntime$initializeWaitableClass() {
	class Waitable {
		#componentIdx;
		#pendingEventFn = null;
		#promise;
		#resolve;
		#reject;
		#waitableSet = null;
		#hasSyncWaiter = !1;
		#idx = null;
		target;
		constructor(args) {
			let { componentIdx } = args;
			this.#componentIdx = componentIdx;
			this.target = args.target;
			this.#resetPromise();
		}
		componentIdx() {
			return this.#componentIdx;
		}
		isInSet() {
			return this.#waitableSet !== null;
		}
		idx() {
			return this.#idx;
		}
		setIdx(idx) {
			if (idx === 0) throw Error("waitable idx cannot be zero");
			this.#idx = idx;
		}
		setTarget(tgt) {
			this.target = tgt;
		}
		#resetPromise() {
			let { promise, resolve, reject } = __jcoEmbeddedRuntime$promiseWithResolvers();
			this.#promise = promise;
			this.#resolve = resolve;
			this.#reject = reject;
		}
		resolve() {
			this.#resolve();
		}
		reject(err) {
			this.#reject(err);
		}
		promise() {
			return this.#promise;
		}
		hasPendingEvent() {
			return this.#pendingEventFn !== null;
		}
		setPendingEvent(fn) {
			__jcoEmbeddedRuntime$debugLog("[Waitable#setPendingEvent()] args", {
				waitable: this,
				inSet: this.#waitableSet
			});
			this.#pendingEventFn = fn;
		}
		getPendingEvent() {
			__jcoEmbeddedRuntime$debugLog("[Waitable#getPendingEvent()] args", {
				waitable: this,
				inSet: this.#waitableSet,
				hasPendingEvent: this.#pendingEventFn !== null
			});
			if (this.#pendingEventFn === null) return null;
			let eventFn = this.#pendingEventFn;
			this.#pendingEventFn = null;
			let e = eventFn();
			this.#resetPromise();
			return e;
		}
		join(waitableSet) {
			__jcoEmbeddedRuntime$debugLog("[Waitable#join()] args", {
				waitable: this,
				waitableSet,
				isRemoval: waitableSet === null
			});
			if (waitableSet === void 0) throw TypeError("waitable set must be not be undefined");
			this.#waitableSet && this.#waitableSet.removeWaitable(this);
			this.#waitableSet = waitableSet;
			waitableSet && waitableSet.addWaitable(this);
		}
		drop() {
			__jcoEmbeddedRuntime$debugLog("[Waitable#drop()] args", {
				componentIdx: this.#componentIdx,
				waitable: this
			});
			this.join(null);
		}
		async waitForPendingEvent(args) {
			let { cstate } = args;
			if (!cstate) throw TypeError("missing component state");
			if (this.#waitableSet !== null || this.#hasSyncWaiter) throw Error("waitable is already in a set/has a sync waiter");
			this.#hasSyncWaiter = !0;
			try {
				await cstate.waitUntil({
					cancellable: !1,
					readyFn: () => this.hasPendingEvent()
				});
			} finally {
				this.#hasSyncWaiter = !1;
			}
		}
	}
	return Waitable;
}
const __jcoEmbeddedRuntime$initializeTasksByComponent = () => new Map();
const __jcoEmbeddedRuntime$initializeCurrentTaskIds = () => [];
const __jcoEmbeddedRuntime$initializeCurrentComponentIdxs = () => [];
const __jcoEmbeddedRuntime$initializeCurrentTaskMayBlock = (platform) => {
	if (platform === !1) return !1;
	let Global = platform.Global;
	if (!Global) throw TypeError("async task registers require WebAssembly.Global");
	return new Global({
		value: "i32",
		mutable: !0
	}, 0);
};
const __jcoEmbeddedRuntime$TASK_INITIAL = "initial";
const __jcoEmbeddedRuntime$TASK_CANCEL_PENDING = "cancel-pending";
const __jcoEmbeddedRuntime$TASK_CANCEL_DELIVERED = "cancel-delivered";
const __jcoEmbeddedRuntime$TASK_RESOLVED = "resolved";
function __jcoEmbeddedRuntime$initializeAsyncTaskClass(context) {
	let { lookup: _lookup, registers: _registers, clearing: _clearing, RuntimeError: _RuntimeError, AsyncSubtask: _Subtask, Waitable: _Waitable, events: _events, determinism: _determinism, FutureValue, scopeCounter: _scopeCounter, scopeTasks: _scopeTasks, storeTrap: _storeTrap } = context;
	class AsyncTask {
		static _ID = 0n;
		static #hostThreadID = 0;
		static State = {
			INITIAL: __jcoEmbeddedRuntime$TASK_INITIAL,
			CANCELLED: "cancelled",
			CANCEL_PENDING: __jcoEmbeddedRuntime$TASK_CANCEL_PENDING,
			CANCEL_DELIVERED: __jcoEmbeddedRuntime$TASK_CANCEL_DELIVERED,
			RESOLVED: __jcoEmbeddedRuntime$TASK_RESOLVED
		};
		static BlockResult = {
			CANCELLED: "block.cancelled",
			NOT_CANCELLED: "block.not-cancelled"
		};
		#id;
		#componentIdx;
		#state;
		#isAsync;
		#isManualAsync;
		#callingWasmExport = !0;
		#lockFreeEntry = !1;
		#preserveFutureResult;
		#entryFnName;
		#onResolveHandlers = [];
		#progressWaiters = [];
		#completionPromise;
		#completionValue;
		#completionReady = !1;
		#settleCompletionPromise;
		#rejected = !1;
		#exitPromise;
		#resolveExitPromise;
		#memoryIdx = null;
		#memory = null;
		#callbackFn = null;
		#callbackFnName = null;
		#postReturnFn = null;
		#getCalleeParamsFn = null;
		#calleeIsAsync = null;
		#admissionTicket = null;
		#funcTypeIsAsync = !1;
		#returnResultTypeIdx = null;
		#parentSubtask = null;
		#errHandling;
		#returnLowerFns = null;
		#resourceScopeId;
		#resourceBorrowCount = 0;
		#resourceLenders = [];
		#resourceScopeExited = !1;
		#subtasks = [];
		#threads = [];
		#entered = !1;
		#exited = !1;
		#errored = null;
		get storage() {
			return this.defaultThread().storage;
		}
		cancelled = !1;
		cancelRequested = !1;
		alwaysTaskReturn = !1;
		returnCalls = 0;
		tmpRetI64HighBits = 0;
		constructor(opts) {
			this.#id = ++AsyncTask._ID;
			this.#resourceScopeId = ++_scopeCounter.value;
			_scopeTasks.set(this.#resourceScopeId, this);
			if (opts?.componentIdx === void 0) throw TypeError("missing component id during task creation");
			this.#componentIdx = opts.componentIdx;
			this.#state = __jcoEmbeddedRuntime$TASK_INITIAL;
			this.#isAsync = opts.isAsync ?? !1;
			this.#isManualAsync = opts.isManualAsync ?? !1;
			this.#preserveFutureResult = opts.preserveFutureResult ?? !1;
			this.#entryFnName = opts.entryFnName;
			this.#callingWasmExport = opts.callingWasmExport !== !1;
			let { promise: completionPromise, resolve: resolveCompletionPromise, reject: rejectCompletionPromise } = __jcoEmbeddedRuntime$promiseWithResolvers();
			this.#completionPromise = completionPromise;
			completionPromise.then(__jcoEmbeddedRuntime$emptyFunc, __jcoEmbeddedRuntime$emptyFunc);
			let completionSettled = !1;
			let settleCompletionPromise = () => {
				if (completionSettled || !this.#completionReady) return;
				completionSettled = !0;
				this.#errored === null ? this.#rejected ? rejectCompletionPromise(this.#completionValue) : this.#preserveFutureResult && this.#completionValue instanceof FutureValue ? this.#completionValue.resolveAsValue(resolveCompletionPromise) : resolveCompletionPromise(this.#completionValue) : rejectCompletionPromise(this.#errored);
			};
			this.#settleCompletionPromise = settleCompletionPromise;
			this.#onResolveHandlers.push((results) => {
				if (this.#parentSubtask !== null) return;
				if (!this.#isAsync && !this.#isManualAsync) return;
				this.#completionValue = results;
				this.#completionReady = !0;
			});
			let { promise: exitPromise, resolve: resolveExitPromise } = __jcoEmbeddedRuntime$promiseWithResolvers();
			this.#exitPromise = exitPromise;
			this.#resolveExitPromise = resolveExitPromise;
			opts.callbackFn && (this.#callbackFn = opts.callbackFn);
			opts.callbackFnName && (this.#callbackFnName = opts.callbackFnName);
			opts.getCalleeParamsFn && (this.#getCalleeParamsFn = opts.getCalleeParamsFn);
			opts.parentSubtask && (this.#parentSubtask = opts.parentSubtask);
			opts.errHandling && (this.#errHandling = opts.errHandling);
		}
		taskState() {
			return this.#state;
		}
		id() {
			return this.#id;
		}
		componentIdx() {
			return this.#componentIdx;
		}
		entryFnName() {
			return this.#entryFnName;
		}
		resourceScopeId() {
			return this.#resourceScopeId;
		}
		addBorrowedHandle() {
			if (this.#resourceScopeExited) throw Error("cannot add a borrow to an exited resource scope");
			this.#resourceBorrowCount++;
		}
		removeBorrowedHandle() {
			if (this.#resourceBorrowCount === 0) throw Error("resource borrow count underflow");
			this.#resourceBorrowCount--;
		}
		addResourceLender(table, handle) {
			if (this.#resourceScopeExited) throw Error("cannot add a lender to an exited resource scope");
			this.#resourceLenders.push({
				table,
				handle
			});
		}
		validateResourceBorrowScope() {
			if (this.#resourceScopeExited) return;
			if (_storeTrap.stopped) {
				this.#resourceLenders = [];
				this.#resourceScopeExited = !0;
				_scopeTasks.delete(this.#resourceScopeId);
				return;
			}
			if (this.#resourceBorrowCount !== 0) throw new _RuntimeError("borrow handles still remain at the end of the call");
			for (let { table, handle } of this.#resourceLenders) {
				let idx = handle << 1;
				let lendCount = table[idx];
				if (!Number.isInteger(lendCount) || lendCount <= 0 || lendCount >= 2 ** 30) throw Error("invalid resource lender state at scope exit");
				table[idx] = lendCount - 1;
			}
			this.#resourceLenders = [];
			this.#resourceScopeExited = !0;
			_scopeTasks.delete(this.#resourceScopeId);
		}
		completionPromise() {
			return this.#completionPromise;
		}
		settleCompletion() {
			this.#settleCompletionPromise();
		}
		exitPromise() {
			return this.#exitPromise;
		}
		waitForProgress() {
			let { promise, resolve } = __jcoEmbeddedRuntime$promiseWithResolvers();
			this.#progressWaiters.push(resolve);
			return promise;
		}
		notifyProgress() {
			let waiters = this.#progressWaiters;
			this.#progressWaiters = [];
			for (let resolve of waiters) resolve();
		}
		isAsync() {
			return this.#isAsync;
		}
		isManualAsync() {
			return this.#isManualAsync;
		}
		isSync() {
			return !this.isAsync();
		}
		getErrHandling() {
			return this.#errHandling;
		}
		hasCallback() {
			return this.#callbackFn !== null;
		}
		getReturnMemoryIdx() {
			return this.#memoryIdx;
		}
		setReturnMemoryIdx(idx) {
			if (idx === null) return;
			this.#memoryIdx = idx;
		}
		getReturnMemory() {
			return this.#memory;
		}
		setReturnMemory(m) {
			if (m === null) return;
			this.#memory = m;
		}
		setReturnLowerFns(fns) {
			this.#returnLowerFns = fns;
		}
		getReturnLowerFns() {
			return this.#returnLowerFns;
		}
		setCalleeIsAsync(value) {
			if (typeof value != "boolean") throw TypeError("callee async state must be a boolean");
			this.#calleeIsAsync = value;
		}
		setParentSubtask(subtask) {
			if (!subtask || !(subtask instanceof _Subtask)) return;
			if (this.#parentSubtask) throw Error("parent subtask can only be set once");
			this.#parentSubtask = subtask;
		}
		getParentSubtask() {
			return this.#parentSubtask;
		}
		getRootTask() {
			let currentSubtask = this.getParentSubtask();
			let task = this;
			for (; currentSubtask;) {
				task = currentSubtask.getParentTask();
				currentSubtask = task.getParentSubtask();
			}
			return task;
		}
		setPostReturnFn(f) {
			if (!f) return;
			if (this.#postReturnFn) throw Error("postReturn fn can only be set once");
			this.#postReturnFn = f;
		}
		setCallbackFn(f, name) {
			if (!f) return;
			if (this.#callbackFn) throw Error("callback fn can only be set once");
			this.#callbackFn = f;
			this.#callbackFnName = name;
		}
		getCallbackFnName() {
			if (!this.#callbackFnName) return;
			return this.#callbackFnName;
		}
		runCallbackFn(...args) {
			if (!this.#callbackFn) throw Error("no callback function has been set for task");
			if (this.#callbackFn._jcoMaySuspend === !1) return __jcoEmbeddedRuntime$withCurrentTaskMeta(_registers, {
				taskID: this.#id,
				threadID: this.defaultThread().id(),
				componentIdx: this.#componentIdx,
				fn: () => this.#callbackFn.apply(null, args)
			});
			return __jcoEmbeddedRuntime$withCurrentTaskMetaAsync(_registers, {
				taskID: this.#id,
				threadID: this.defaultThread().id(),
				componentIdx: this.#componentIdx,
				fn: () => this.#callbackFn.apply(null, args)
			});
		}
		getCalleeParams() {
			if (!this.#getCalleeParamsFn) throw Error("missing/invalid getCalleeParamsFn");
			return this.#getCalleeParamsFn();
		}
		mayBlock() {
			return this.isAsync() || this.isManualAsync() || this.isResolvedState() || this.#funcTypeIsAsync;
		}
		setFuncTypeIsAsync(v) {
			this.#funcTypeIsAsync = v;
		}
		setReturnResultTypeIdx(v) {
			this.#returnResultTypeIdx = v;
		}
		returnResultTypeIdx() {
			return this.#returnResultTypeIdx;
		}
		mayEnter(task) {
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			if (cstate.hasBackpressure()) {
				__jcoEmbeddedRuntime$debugLog("[AsyncTask#mayEnter()] disallowed due to backpressure", { taskID: this.#id });
				return !1;
			}
			if (!cstate.callingSyncImport()) {
				__jcoEmbeddedRuntime$debugLog("[AsyncTask#mayEnter()] disallowed due to sync import call", { taskID: this.#id });
				return !1;
			}
			if (!Reflect.get(cstate, "callingSyncExport") || task.isAsync) {
				__jcoEmbeddedRuntime$debugLog("[AsyncTask#mayEnter()] disallowed due to sync export w/ sync pending", { taskID: this.#id });
				return !1;
			}
			return !0;
		}
		enterSync() {
			if (this.needsExclusiveLock()) {
				let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
				if (!cstate.isExclusivelyLocked()) cstate.exclusiveLock(this.#id);
				else {
					this.#lockFreeEntry = !0;
					__jcoEmbeddedRuntime$debugLog("[AsyncTask#enterSync()] entering without exclusive lock", {
						taskID: this.#id,
						componentIdx: this.#componentIdx
					});
				}
			}
			return !0;
		}
		tryEnter() {
			if (this.#entered) throw Error(`task with ID [${this.#id}] should not be entered twice`);
			if (this.deliverPendingCancel({ cancellable: !0 })) {
				this.cancel();
				return !1;
			}
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			if (this.isSync()) {
				this.#entered = !0;
				return !0;
			}
			if (cstate.hasBackpressure()) return null;
			if (cstate.hasPendingAdmissions()) return null;
			if (this.needsExclusiveLock()) {
				if (cstate.isExclusivelyLocked()) return null;
				cstate.exclusiveLock(this.#id);
			}
			if (this.deliverPendingCancel({ cancellable: !0 })) {
				cstate.exclusiveRelease(this.#id);
				this.cancel();
				return !1;
			}
			this.#entered = !0;
			return !0;
		}
		async enter(opts) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#enter()] args", {
				taskID: this.#id,
				componentIdx: this.#componentIdx,
				subtaskID: this.getParentSubtask()?.id(),
				args: opts,
				entryFnName: this.#entryFnName
			});
			if (opts?.isHost) return this.enterHost();
			if (this.#entered) throw Error(`task with ID [${this.#id}] should not be entered twice`);
			if (this.deliverPendingCancel({ cancellable: !0 })) {
				this.cancel();
				return !1;
			}
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			if (this.isSync()) {
				this.#entered = !0;
				this.#isManualAsync && this.needsExclusiveLock() && await cstate.acquireExclusiveLock(this.#id);
				return this.#entered;
			}
			let ticket = cstate.takeAdmissionTicket(this.#id);
			this.#admissionTicket = ticket;
			let entered = !1;
			try {
				entered = await this.#enterQueued(cstate, ticket);
				return entered;
			} finally {
				entered || this.endFirstSlice();
			}
		}
		endFirstSlice() {
			let ticket = this.#admissionTicket;
			if (ticket === null) return;
			this.#admissionTicket = null;
			__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx).releaseAdmissionTicket(ticket);
		}
		async #enterQueued(cstate, ticket) {
			await cstate.waitForAdmissionTurn(ticket);
			if (this.isResolvedState() || this.isCancelled()) return !1;
			for (;;) {
				if (cstate.hasBackpressure()) {
					cstate.addBackpressureWaiter();
					let result = await this.waitUntil({
						readyFn: () => !cstate.hasBackpressure(),
						cancellable: !0
					});
					cstate.removeBackpressureWaiter();
					if (!result || this.isCancelled()) {
						this.isResolvedState() || this.cancel();
						return !1;
					}
				}
				if (this.needsExclusiveLock()) {
					await cstate.acquireExclusiveLock(this.#id);
					if (cstate.hasBackpressure()) {
						cstate.exclusiveRelease(this.#id);
						continue;
					}
				}
				break;
			}
			try {
				cstate.throwIfInterrupted();
			} catch (err) {
				cstate.exclusiveRelease(this.#id);
				this.setErrored(err);
				return !1;
			}
			if (this.isResolvedState() || this.isCancelled()) {
				cstate.exclusiveRelease(this.#id);
				return !1;
			}
			if (this.deliverPendingCancel({ cancellable: !0 })) {
				cstate.exclusiveRelease(this.#id);
				this.cancel();
				return !1;
			}
			this.#entered = !0;
			return this.#entered;
		}
		isRunningState() {
			return this.#state !== __jcoEmbeddedRuntime$TASK_RESOLVED;
		}
		isResolvedState() {
			return this.#state === __jcoEmbeddedRuntime$TASK_RESOLVED;
		}
		isResolved() {
			return this.#state === __jcoEmbeddedRuntime$TASK_RESOLVED;
		}
		isExited() {
			return this.#exited;
		}
		async waitUntil(opts) {
			let { readyFn, cancellable } = opts;
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#waitUntil()] args", {
				taskID: this.#id,
				args: { cancellable }
			});
			return await this.suspendUntil({
				readyFn,
				cancellable
			});
		}
		async yieldUntil(opts) {
			let { readyFn, cancellable } = opts;
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#yieldUntil()]", {
				taskID: this.#id,
				args: { cancellable },
				componentIdx: this.#componentIdx
			});
			return {
				code: await this.immediateSuspend({
					readyFn,
					cancellable
				}) ? _events.NONE : _events.TASK_CANCELLED,
				payload0: 0,
				payload1: 0
			};
		}
		async suspendUntil(opts) {
			let { cancellable, readyFn } = opts;
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#suspendUntil()] args", {
				taskID: this.#id,
				args: { cancellable },
				componentIdx: this.#componentIdx
			});
			if (this.deliverPendingCancel({ cancellable })) return !1;
			return await this.immediateSuspendUntil({
				readyFn,
				cancellable
			});
		}
		suspendUntilCallback(opts, onResume) {
			let { cancellable, readyFn } = opts;
			if (this.deliverPendingCancel({ cancellable })) {
				onResume(!1);
				return;
			}
			__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx).suspendTask({
				task: this,
				cancellable: !!cancellable,
				readyFn: () => {
					if (cancellable && this.#state === __jcoEmbeddedRuntime$TASK_CANCEL_PENDING) return !0;
					return readyFn();
				},
				onResume: (keepGoing) => {
					keepGoing && this.deliverPendingCancel({ cancellable }) && (keepGoing = !1);
					onResume(keepGoing);
				}
			});
		}
		async immediateSuspendUntil(opts) {
			let { cancellable, readyFn } = opts;
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#immediateSuspendUntil()] args", {
				args: {
					cancellable,
					readyFn
				},
				taskID: this.#id,
				componentIdx: this.#componentIdx
			});
			if (readyFn() && _determinism === "random" && __jcoEmbeddedRuntime$coinFlip()) return !0;
			return await this.immediateSuspend({
				cancellable,
				readyFn
			});
		}
		async immediateSuspend(opts) {
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			let thread = this.#entered ? cstate.threads.get(__jcoEmbeddedRuntime$getCurrentTaskMeta(_registers, this.#componentIdx).threadID) : this.defaultThread();
			if (!thread || thread.task() !== this) throw Error("invalid current thread for wait");
			return thread.suspend({
				...opts,
				releaseLock: !1
			});
		}
		deliverPendingCancel(opts) {
			let { cancellable } = opts;
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#deliverPendingCancel()]", {
				args: { cancellable },
				taskID: this.#id,
				componentIdx: this.#componentIdx
			});
			if (cancellable && this.#state === __jcoEmbeddedRuntime$TASK_CANCEL_PENDING) {
				this.#state = __jcoEmbeddedRuntime$TASK_CANCEL_DELIVERED;
				return !0;
			}
			return !1;
		}
		isCancelled() {
			return this.cancelled;
		}
		cancellationRequested() {
			return this.cancelRequested;
		}
		requestCancellation() {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#requestCancellation()] args", {
				taskID: this.#id,
				componentIdx: this.#componentIdx,
				state: this.#state
			});
			if (this.isResolvedState() || this.cancelRequested) return;
			this.cancelRequested = !0;
			if (this.#state === __jcoEmbeddedRuntime$TASK_INITIAL) {
				this.#state = __jcoEmbeddedRuntime$TASK_CANCEL_PENDING;
				if (!this.#entered) {
					this.deliverPendingCancel({ cancellable: !0 });
					this.cancel();
					let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
					cstate.resumeTaskByID(this.#id);
					cstate.cancelExclusiveLockWaiter(this.#id);
					this.exit({ skipExclusiveLockCheck: !0 });
					return;
				}
			}
			__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx).runTickLoop();
		}
		cancel(args) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#cancel()] args", {});
			if (this.taskState() !== __jcoEmbeddedRuntime$TASK_CANCEL_DELIVERED) throw Error("`task.cancel` called by task which has not been cancelled");
			this.validateResourceBorrowScope();
			this.cancelled = !0;
			this.onResolve(args?.error ?? null);
			this.#state = __jcoEmbeddedRuntime$TASK_RESOLVED;
			this.#entered || this.notifyProgress();
		}
		onResolve(taskValue) {
			let handlers = this.#onResolveHandlers;
			this.#onResolveHandlers = [];
			for (let f of handlers) try {
				f(taskValue);
			} catch (err) {
				__jcoEmbeddedRuntime$debugLog("[AsyncTask#onResolve] error during task resolve handler", err);
				throw err;
			}
			if (this.#rejected) {
				this.#parentSubtask?.reject(taskValue);
				return;
			}
			let parentSubtaskPending = this.#parentSubtask && !this.#parentSubtask.isResolved();
			let taskReturned = !this.isCancelled();
			if (parentSubtaskPending && taskReturned) {
				let meta = this.#parentSubtask.getCallMetadata();
				if (meta.returnFn && !meta.returnFnCalled) {
					__jcoEmbeddedRuntime$debugLog("[AsyncTask#onResolve()] running returnFn", {
						componentIdx: this.#componentIdx,
						taskID: this.#id,
						subtaskID: this.#parentSubtask.id()
					});
					let callerTask = this.#parentSubtask.getParentTask();
					__jcoEmbeddedRuntime$withCurrentTaskMeta(_registers, {
						taskID: callerTask.id(),
						threadID: meta.callerThreadID,
						componentIdx: callerTask.componentIdx(),
						fn: () => meta.returnFn.apply(null, [taskValue, meta.resultPtr])
					});
					meta.returnFnCalled = !0;
				}
			}
			if (this.#postReturnFn && taskReturned) {
				__jcoEmbeddedRuntime$debugLog("[AsyncTask#onResolve()] running post return ", {
					componentIdx: this.#componentIdx,
					taskID: this.#id
				});
				try {
					__jcoEmbeddedRuntime$withCurrentTaskMeta(_registers, {
						taskID: this.#id,
						threadID: this.defaultThread().id(),
						componentIdx: this.#componentIdx,
						fn: () => this.#postReturnFn(taskValue)
					});
				} catch (err) {
					err = __jcoEmbeddedRuntime$postReturnTrap(context.postReturn, this.#componentIdx, err);
					this.reject(err);
					throw err;
				}
			}
			parentSubtaskPending && this.#parentSubtask.onResolve(taskValue);
		}
		registerOnResolveHandler(f) {
			this.#onResolveHandlers.push(f);
		}
		isRejected() {
			return this.#rejected;
		}
		isErrored() {
			return this.#errored;
		}
		setErrored(err) {
			this.#errored === null && (this.#errored = err);
		}
		stop(err) {
			this.reject(err);
			this.#completionReady = !0;
			this.#settleCompletionPromise();
		}
		reject(taskErr) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#reject()] args", {
				componentIdx: this.#componentIdx,
				taskID: this.#id,
				parentSubtask: this.#parentSubtask,
				parentSubtaskID: this.#parentSubtask?.id(),
				entryFnName: this.entryFnName(),
				callbackFnName: this.#callbackFnName,
				errMsg: taskErr.message
			});
			this.setErrored(taskErr);
			if (this.#rejected) return;
			if (this.isResolvedState()) {
				this.#rejected = !0;
				this.#errored = taskErr;
				let parentTask = this.#parentSubtask?.getParentTask();
				parentTask && parentTask.reject(taskErr);
				return;
			}
			this.#rejected = !0;
			this.cancelRequested = !0;
			this.#state = __jcoEmbeddedRuntime$TASK_CANCEL_PENDING;
			this.deliverPendingCancel({ cancellable: !0 });
			this.cancel({ error: taskErr });
		}
		resolve(results) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#resolve()] args", {
				componentIdx: this.#componentIdx,
				taskID: this.#id,
				entryFnName: this.entryFnName(),
				callbackFnName: this.#callbackFnName
			});
			if (this.#state === __jcoEmbeddedRuntime$TASK_RESOLVED) {
				if (this.#errored !== null) throw this.#errored;
				throw Error(`(component [${this.#componentIdx}]) task [${this.#id}]  is already resolved (did you forget to wait for an import?)`);
			}
			this.validateResourceBorrowScope();
			this.#state = __jcoEmbeddedRuntime$TASK_RESOLVED;
			switch (results.length) {
				case 0:
					this.onResolve(void 0);
					break;
				case 1:
					this.onResolve(results[0]);
					break;
				default:
					__jcoEmbeddedRuntime$debugLog("[AsyncTask#resolve()] unexpected number of results", {
						componentIdx: this.#componentIdx,
						results,
						taskID: this.#id,
						subtaskID: this.#parentSubtask?.id(),
						entryFnName: this.#entryFnName,
						callbackFnName: this.#callbackFnName
					});
					throw Error("unexpected number of results");
			}
		}
		exit(args) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#exit()]", {
				componentIdx: this.#componentIdx,
				taskID: this.#id
			});
			this.endFirstSlice();
			if (this.#exited) throw Error("task has already exited");
			this.#checkThreadExit();
			this.validateResourceBorrowScope();
			let state = this.#componentIdx === -1 ? null : __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			if (!state && this.#componentIdx !== -1) throw Error("missing async state for component [" + this.#componentIdx + "]");
			if (state && !args?.skipExclusiveLockCheck && !this.#lockFreeEntry && this.needsExclusiveLock() && !state.exclusivelyLockedBy(this.#id)) throw Error(`task [${this.#id}] exit: component [${this.#componentIdx}] should have been exclusively locked by it`);
			state && state.exclusiveRelease(this.#id);
			this.notifyProgress();
			try {
				this.#parentSubtask === null && (this.#isAsync || this.#isManualAsync) && this.#settleCompletionPromise();
				this.#resolveExitPromise();
			} catch (err) {
				console.error("error during task exit handler", err);
				throw err;
			}
			this.#exited = !0;
			this.removeThread(this.defaultThread());
			this.#threads.length > 0 && __jcoEmbeddedRuntime$clearCurrentThread(_clearing, this.#componentIdx, this.#id, { preserveTask: !0 });
		}
		needsExclusiveLock() {
			if (this.#componentIdx === -1) return !1;
			if (!this.#callingWasmExport) return !1;
			if (!this.#funcTypeIsAsync) return !1;
			return !this.#isAsync || this.hasCallback() || this.#calleeIsAsync === !1;
		}
		createSubtask(args) {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#createSubtask()] args", args);
			let { componentIdx, childTask, callMetadata, fnName, isAsync, isManualAsync } = args;
			if (!__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx)) throw Error(`invalid/missing async state for component idx [${componentIdx}]`);
			let waitable = new _Waitable({
				componentIdx: this.#componentIdx,
				target: `subtask (internal ID [${this.#id}])`
			});
			let newSubtask = new _Subtask({
				componentIdx,
				childTask,
				parentTask: this,
				callMetadata,
				isAsync,
				isManualAsync,
				fnName,
				waitable
			});
			this.#subtasks.push(newSubtask);
			newSubtask.setTarget(`subtask (internal ID [${newSubtask.id()}], waitable [${waitable.idx()}], component [${componentIdx}])`);
			return newSubtask;
		}
		getLatestSubtask() {
			return this.#subtasks.at(-1);
		}
		getSubtaskByWaitableRep(rep) {
			if (rep === void 0) throw TypeError("missing rep");
			return this.#subtasks.find((s) => s.waitableRep() === rep);
		}
		currentSubtask() {
			__jcoEmbeddedRuntime$debugLog("[AsyncTask#currentSubtask()]");
			if (this.#subtasks.length === 0) return;
			return this.#subtasks.at(-1);
		}
		removeSubtask(subtask) {
			if (this.#subtasks.length === 0) throw Error("cannot end current subtask: no current subtask");
			this.#subtasks = this.#subtasks.filter((t) => t !== subtask);
			return subtask;
		}
		cancellationPending() {
			return this.#state === __jcoEmbeddedRuntime$TASK_CANCEL_PENDING;
		}
		enterHost() {
			if (this.#entered) throw Error(`task with ID [${this.#id}] should not be entered twice`);
			if (this.deliverPendingCancel({ cancellable: !0 })) {
				this.cancel();
				return !1;
			}
			__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			this.#entered = !0;
			let parentTask = this.#parentSubtask?.getParentTask();
			(parentTask?.taskState() === __jcoEmbeddedRuntime$TASK_CANCEL_DELIVERED || parentTask && !parentTask.hasCallback()) && parentTask.notifyProgress();
			return this.#entered;
		}
		defaultThread() {
			return this.#threads[0];
		}
		removeThread(thread) {
			this.#checkThreadExit();
			this.settleCompletion();
			this.#componentIdx !== -1 && __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx).threads.remove(thread.id());
			this.#threads = this.#threads.filter((t) => t !== thread);
			this.#exited && this.#threads.length === 0 && __jcoEmbeddedRuntime$clearCurrentThread(_clearing, this.#componentIdx, this.#id);
		}
		#checkThreadExit() {
			if (this.#threads.length === 1 && !this.isResolvedState() && !this.isRejected()) {
				let err = new _RuntimeError(`(component [${this.#componentIdx}]) task [${this.#id}] exited without resolution`);
				throw this.#componentIdx === -1 ? err : __jcoEmbeddedRuntime$recordTrap(context.traps, this.#componentIdx, err);
			}
		}
		addThread(thread) {
			if (this.#componentIdx === -1) {
				thread.setId(++AsyncTask.#hostThreadID);
				this.#threads.push(thread);
				return thread;
			}
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			thread.setId(cstate.threads.insert(thread));
			this.#threads.push(thread);
			return thread;
		}
		calleeIsAsync() {
			return this.#calleeIsAsync === !0;
		}
	}
	return AsyncTask;
}
function __jcoEmbeddedRuntime$initializeAsyncSubtaskClass(context) {
	let { lookup: _lookup, memories: _memories, disposeSymbol: _disposeSymbol, RuntimeError } = context;
	class AsyncSubtask {
		static _ID = 0n;
		static State = {
			STARTING: 0,
			STARTED: 1,
			RETURNED: 2,
			CANCELLED_BEFORE_STARTED: 3,
			CANCELLED_BEFORE_RETURNED: 4
		};
		#id;
		#state = 0;
		#componentIdx;
		#parentTask;
		#childTask = null;
		#cancelRequested = !1;
		#lenders = null;
		#waitable;
		#callbackFn = null;
		#postReturnFn = null;
		#onProgressFn = null;
		#callMetadata = {};
		#resolved = !1;
		#onResolveHandlers = [];
		#onStartHandlers = [];
		#result = null;
		#resultSet = !1;
		#hostPendingResult = null;
		fnName;
		target;
		isAsync;
		isManualAsync;
		cancelProgress = null;
		constructor(args) {
			if (typeof args.componentIdx != "number") throw Error("invalid componentIdx for subtask creation");
			this.#componentIdx = args.componentIdx;
			this.#id = ++AsyncSubtask._ID;
			this.fnName = args.fnName;
			if (!args.parentTask) throw Error("missing parent task during subtask creation");
			this.#parentTask = args.parentTask;
			args.childTask && (this.#childTask = args.childTask);
			if (!args.waitable) throw Error("missing/invalid waitable");
			this.#waitable = args.waitable;
			args.callMetadata && (this.#callMetadata = args.callMetadata);
			this.#lenders = [];
			this.target = args.target;
			this.isAsync = args.isAsync;
			this.isManualAsync = args.isManualAsync;
		}
		id() {
			return this.#id;
		}
		parentTaskID() {
			return this.#parentTask?.id();
		}
		childTaskID() {
			return this.#childTask?.id();
		}
		state() {
			return this.#state;
		}
		getWaitable() {
			return this.#waitable;
		}
		waitable() {
			return this.#waitable;
		}
		waitableRep() {
			return this.#waitable.idx();
		}
		ensureHandle() {
			let existing = this.#waitable.idx();
			if (existing != null) return existing;
			let idx = this.#getComponentState().handles.insert(this);
			this.#waitable.setIdx(idx);
			this.#waitable.setTarget(`waitable for subtask (waitable id [${idx}], subtask internal ID [${this.id()}])`);
			return idx;
		}
		join(set) {
			return this.#waitable.join(set);
		}
		getPendingEvent() {
			return this.#waitable.getPendingEvent();
		}
		hasPendingEvent() {
			return this.#waitable.hasPendingEvent();
		}
		setPendingEvent(fn) {
			return this.#waitable.setPendingEvent(fn);
		}
		setTarget(tgt) {
			this.target = tgt;
		}
		getResult() {
			if (!this.#resultSet) throw Error("subtask result has not been set");
			return this.#result;
		}
		setResult(v) {
			if (this.#resultSet) throw Error("subtask result has already been set");
			this.#result = v;
			this.#resultSet = !0;
		}
		componentIdx() {
			return this.#componentIdx;
		}
		setChildTask(t) {
			if (!t) throw Error("cannot set missing/invalid child task on subtask");
			if (this.#childTask) throw Error("child task is already set on subtask");
			if (this.#parentTask === t) throw Error("parent cannot be child");
			this.#childTask = t;
		}
		getChildTask() {
			return this.#childTask;
		}
		getParentTask() {
			return this.#parentTask;
		}
		setCallbackFn(f, _name) {
			if (!f) return;
			if (this.#callbackFn) throw Error("callback fn can only be set once");
			this.#callbackFn = f;
		}
		getCallbackFnName() {
			return this.#callbackFn?.name;
		}
		setPostReturnFn(f) {
			if (!f) return;
			if (this.#postReturnFn) throw Error("postReturn fn can only be set once");
			this.#postReturnFn = f;
		}
		setOnProgressFn(f) {
			if (this.#onProgressFn) throw Error("on progress fn can only be set once");
			this.#onProgressFn = f;
		}
		isNotStarted() {
			return this.#state == 0;
		}
		cancellationRequested() {
			return this.#cancelRequested;
		}
		requestCancellation() {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#requestCancellation()] args", {
				componentIdx: this.#componentIdx,
				subtaskID: this.#id,
				state: this.#state,
				childTaskID: this.childTaskID(),
				fnName: this.fnName
			});
			if (this.#cancelRequested) throw Error("cancellation has already been requested for this subtask");
			this.#cancelRequested = !0;
			if (this.#resolved) return;
			if (this.#childTask) {
				this.#childTask.requestCancellation();
				return;
			}
			this.onResolve(null);
			this.#disposeHostPendingResult();
		}
		setHostPendingResult(v) {
			if (!__jcoEmbeddedRuntime$isPromiseLike(v)) return;
			this.#hostPendingResult = v;
			this.#resolved && this.#state !== 2 && this.#disposeHostPendingResult();
		}
		#disposeHostPendingResult() {
			let pending = this.#hostPendingResult;
			if (!pending) return;
			this.#hostPendingResult = null;
			__jcoEmbeddedRuntime$disposeHostValue(_disposeSymbol, pending);
		}
		registerOnStartHandler(f) {
			this.#onStartHandlers.push(f);
		}
		onStart(args) {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#onStart()] args", {
				componentIdx: this.#componentIdx,
				subtaskID: this.#id,
				parentTaskID: this.parentTaskID(),
				fnName: this.fnName,
				args
			});
			this.#onProgressFn?.();
			this.#parentTask.notifyProgress();
			this.#state = 1;
			let result;
			this.#callMetadata.startFn && (result = this.#callMetadata.startFn.apply(null, args?.startFnParams ?? []));
			return result;
		}
		registerOnResolveHandler(f) {
			this.#onResolveHandlers.push(f);
		}
		reject(subtaskErr) {
			if (this.#resolved) return;
			this.#onProgressFn?.();
			if (this.#state >= 2) throw Error("cannot reject a completed subtask");
			this.#state = this.#state === 0 ? 3 : 4;
			this.#resolved = !0;
			this.#hostPendingResult = null;
			this.#parentTask.removeSubtask(this);
			this.#parentTask.reject(subtaskErr);
		}
		onResolve(subtaskValue) {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#onResolve()] args", {
				componentIdx: this.#componentIdx,
				subtaskID: this.#id,
				isAsync: this.isAsync,
				childTaskID: this.childTaskID(),
				parentTaskID: this.parentTaskID(),
				parentTaskFnName: this.#parentTask?.entryFnName(),
				fnName: this.fnName
			});
			if (this.#resolved) throw Error("subtask has already been resolved");
			this.#onProgressFn?.();
			if (subtaskValue === null && this.#cancelRequested) {
				if (this.#state >= 2) throw Error("resolved subtask must have been started before cancellation");
				this.#state = this.#state === 0 ? 3 : 4;
			} else {
				if (this.#state !== 1) throw Error("resolved subtask must have been started before completion");
				this.#state = 2;
				this.#hostPendingResult = null;
			}
			this.setResult(subtaskValue);
			for (let f of this.#onResolveHandlers) try {
				f(subtaskValue);
			} catch (err) {
				console.error("error during subtask resolve handler", err);
				throw err;
			}
			let callMetadata = this.getCallMetadata();
			let memory = callMetadata.memory ?? this.#parentTask?.getReturnMemory() ?? __jcoEmbeddedRuntime$lookupMemories(_memories, { componentIdx: this.#parentTask.componentIdx() })[0]?.memory;
			if (this.#state === 2 && callMetadata && !callMetadata.returnFn && (this.isAsync || callMetadata.funcTypeIsAsync) && callMetadata.resultPtr && memory) {
				let { resultPtr, realloc } = callMetadata;
				let lowers = callMetadata.lowers;
				lowers && lowers.length > 0 && lowers[0]({
					componentIdx: this.#componentIdx,
					memory,
					realloc,
					vals: [subtaskValue],
					storagePtr: resultPtr,
					stringEncoding: callMetadata.stringEncoding
				});
			}
			this.#resolved = !0;
			this.#parentTask.removeSubtask(this);
			if (!this.isAsync) {
				this.deliverResolve();
				let rep = this.waitableRep();
				if (rep) try {
					if (this.#getComponentState().handles.remove(rep) !== this) throw Error("unexpectedly received non-self Subtask from handle removal");
					this.drop();
				} catch (err) {
					__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#onResolve()] failed to remove subtask after sync subtask completion", err);
				}
			}
		}
		getStateNumber() {
			return this.#state;
		}
		isReturned() {
			return this.#state === 2;
		}
		getCallMetadata() {
			return this.#callMetadata;
		}
		isResolved() {
			return this.#state >= 2;
		}
		addLender(handle) {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#addLender()] args", { handle });
			if (!handle || typeof handle.lends != "number") throw Error("missing/invalid lender handle [" + handle + "]");
			if (this.#lenders === null || this.isResolved()) throw Error("subtask has no lendors or has already been resolved");
			handle.lends++;
			this.#lenders.push(handle);
		}
		deliverResolve() {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#deliverResolve()] args", {
				lenders: this.#lenders,
				parentTaskID: this.parentTaskID(),
				subtaskID: this.#id,
				childTaskID: this.childTaskID(),
				resolved: this.isResolved(),
				resolveDelivered: this.resolveDelivered()
			});
			if (this.resolveDelivered() || !this.isResolved()) throw Error("subtask cannot deliver resolution twice, and the subtask must be resolved");
			for (let lender of this.#lenders) lender.lends--;
			this.#lenders = null;
		}
		resolveDelivered() {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#resolveDelivered()] args", {});
			if (this.#lenders === null && !this.isResolved()) throw Error("invalid subtask state, lenders missing and subtask has not been resolved");
			return this.#lenders === null;
		}
		drop() {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#drop()] args", {
				componentIdx: this.#componentIdx,
				parentTaskID: this.#parentTask?.id(),
				parentTaskFnName: this.#parentTask?.entryFnName(),
				childTaskID: this.#childTask?.id(),
				childTaskFnName: this.#childTask?.entryFnName(),
				subtaskFnName: this.fnName
			});
			if (!this.#waitable) throw Error("missing/invalid inner waitable");
			if (!this.resolveDelivered()) throw new RuntimeError("cannot drop a subtask which has not yet resolved");
			this.#waitable && this.#waitable.drop();
		}
		#getComponentState() {
			let state = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			if (!state) throw Error("invalid/missing async state for component [" + this.#componentIdx + "]");
			return state;
		}
		getWaitableHandleIdx() {
			__jcoEmbeddedRuntime$debugLog("[AsyncSubtask#getWaitableHandleIdx()] args", {});
			if (!this.#waitable) throw Error("missing/invalid waitable");
			return this.waitableRep();
		}
	}
	return AsyncSubtask;
}
function __jcoEmbeddedRuntime$lowerImportBackwardsCompat(_context, args, ...params) {
	__jcoEmbeddedRuntime$debugLog("[_lowerImportBackwardsCompat()] args", {
		args,
		params
	});
	let { componentIdx, isAsync, isManualAsync, resultLowerFns, hasResultPointer, funcTypeIsAsync, memoryIdx, getMemoryFn, getReallocFn, importFn, stringEncoding } = args;
	__jcoEmbeddedRuntime$checkMayLeave(_context.mayLeave, componentIdx);
	let meta = __jcoEmbeddedRuntime$getCurrentTaskMeta(_context.registers, componentIdx);
	let taskMeta = meta && __jcoEmbeddedRuntime$getCurrentTask(_context, componentIdx, meta.taskID);
	let createdTask;
	if (!taskMeta) {
		if (funcTypeIsAsync || isAsync && !isManualAsync) throw Error("p3 async wasm exports cannot use backwards compat auto-task init");
		let { task: newTask, taskID: newTaskID, threadID: newThreadID } = __jcoEmbeddedRuntime$createNewCurrentImplicitThread(_context.creation, {
			componentIdx,
			isAsync,
			isManualAsync,
			callingWasmExport: !1
		});
		createdTask = newTask;
		createdTask.registerOnResolveHandler(() => {
			__jcoEmbeddedRuntime$clearCurrentTaskMeta(_context.registers, {
				taskID: newTaskID,
				threadID: newThreadID,
				componentIdx: task.componentIdx()
			});
		});
		__jcoEmbeddedRuntime$setCurrentTaskMeta(_context.registers, {
			componentIdx,
			taskID: newTaskID,
			threadID: newThreadID
		});
		taskMeta = __jcoEmbeddedRuntime$getCurrentTask(_context, componentIdx, newTaskID);
	}
	if (!taskMeta) throw Error("invalid/missing async task meta");
	let task = taskMeta.task;
	if (!task) throw Error("invalid/missing async task");
	__jcoEmbeddedRuntime$getOrCreateAsyncState(_context.lookup, componentIdx);
	if (!task.mayBlock() && funcTypeIsAsync && !isAsync) throw Error("non async exports cannot synchronously call async functions");
	let memory = getMemoryFn();
	let resultPtr = hasResultPointer ? params[params.length - 1] >>> 0 : void 0;
	let subtask = task.createSubtask({
		componentIdx,
		parentTask: task,
		fnName: importFn.fnName,
		isAsync,
		isManualAsync,
		callMetadata: {
			memoryIdx,
			memory,
			realloc: getReallocFn?.(),
			getReallocFn,
			resultPtr,
			lowers: resultLowerFns,
			funcTypeIsAsync,
			stringEncoding
		}
	});
	task.setReturnMemoryIdx(memoryIdx);
	task.setReturnMemory(getMemoryFn());
	subtask.onStart();
	if (!isManualAsync && !isAsync && !funcTypeIsAsync) {
		createdTask && createdTask.enterSync();
		importFn(...params);
		if (!funcTypeIsAsync && !subtask.isReturned()) throw Error("post-execution subtasks must either be async or returned");
		let syncRes = subtask.getResult();
		if (createdTask) {
			createdTask.resolve([syncRes]);
			createdTask.exit();
		}
		return syncRes;
	}
	if (!isManualAsync && !isAsync && funcTypeIsAsync) {
		let { promise, resolve, reject } = __jcoEmbeddedRuntime$promiseWithResolvers();
		queueMicrotask(async () => {
			try {
				await importFn(...params);
				subtask.isResolved() || await task.suspendUntil({ readyFn: () => subtask.isResolved() });
				resolve(subtask.getResult());
			} catch (err) {
				reject(err);
			}
		});
		return promise;
	}
	let subtaskState = subtask.getStateNumber();
	if (subtaskState < 0 || subtaskState >= 16) throw Error("invalid subtask state, out of valid range");
	subtask.setOnProgressFn(() => {
		subtask.setPendingEvent(() => {
			subtask.isResolved() && subtask.deliverResolve();
			return {
				code: _context.events.SUBTASK,
				payload0: subtask.waitableRep(),
				payload1: subtask.getStateNumber()
			};
		});
	});
	if (!isAsync && !funcTypeIsAsync && isManualAsync) {
		__jcoEmbeddedRuntime$debugLog("[_lowerImportBackwardsCompat()] calling lowered import", {
			importFn,
			params
		});
		createdTask && createdTask.enterSync();
		try {
			let result = importFn(...params);
			let isPromise = __jcoEmbeddedRuntime$isPromiseLike(result);
			createdTask && createdTask.resolve([isPromise ? void 0 : result]);
			if (!isPromise) return subtask.getResult();
			return Promise.resolve(result).then(() => subtask.getResult());
		} catch (error) {
			createdTask && createdTask.reject(error);
			throw error;
		} finally {
			createdTask && createdTask.exit();
		}
	}
	queueMicrotask(async () => {
		try {
			__jcoEmbeddedRuntime$debugLog("[_lowerImportBackwardsCompat()] calling lowered import", {
				importFn,
				params
			});
			createdTask && await createdTask.enter();
			let asyncRes = await importFn(...params);
			createdTask && createdTask.resolve([asyncRes]);
		} catch (err) {
			__jcoEmbeddedRuntime$debugLog("[_lowerImportBackwardsCompat()] import fn error:", err);
			task.setErrored(err);
			task.reject(err);
		}
	});
	__jcoEmbeddedRuntime$debugLog("[_lowerImportBackwardsCompat()] async-lowered import return", {
		fnName: importFn.fnName,
		componentIdx,
		subtaskID: subtask.id(),
		waitableRep: subtask.waitableRep(),
		subtaskState,
		packedResult: Number(subtask.waitableRep()) << 4 | subtaskState
	});
	return Number(subtask.ensureHandle()) << 4 | subtaskState;
}
const __jcoEmbeddedRuntime$THREAD_NOT_STARTED = "not-started";
const __jcoEmbeddedRuntime$THREAD_RUNNING = "running";
const __jcoEmbeddedRuntime$THREAD_COMPLETED = "completed";
function __jcoEmbeddedRuntime$initializeAsyncThreadClass(context) {
	let { lookup: _lookup, registers: _registers } = context;
	class AsyncThread {
		static State = {
			NOT_STARTED: __jcoEmbeddedRuntime$THREAD_NOT_STARTED,
			RUNNING: __jcoEmbeddedRuntime$THREAD_RUNNING,
			COMPLETED: __jcoEmbeddedRuntime$THREAD_COMPLETED
		};
		#id = null;
		#componentIdx;
		#task;
		#state;
		#startFn = null;
		storage = [0, 0];
		constructor(opts) {
			if (opts?.componentIdx === void 0) throw TypeError("missing component id during thread creation");
			this.#componentIdx = opts.componentIdx;
			if (!opts?.task) throw TypeError("missing task during thread creation");
			this.#task = opts.task;
			if (opts.startFn) {
				this.#startFn = opts.startFn;
				this.#state = __jcoEmbeddedRuntime$THREAD_NOT_STARTED;
			} else this.#state = __jcoEmbeddedRuntime$THREAD_RUNNING;
		}
		id() {
			return this.#id;
		}
		setId(id) {
			if (this.#id !== null) throw Error("thread id can only be assigned once");
			this.#id = id;
		}
		componentIdx() {
			return this.#componentIdx;
		}
		task() {
			return this.#task;
		}
		taskID() {
			return this.#task.id();
		}
		state() {
			return this.#state;
		}
		isCancelled() {
			return this.#task.isCancelled();
		}
		isRejected() {
			return this.#task.isRejected();
		}
		notifyProgress() {
			return this.#task.notifyProgress();
		}
		entryFnName() {
			return this.#task.entryFnName();
		}
		getParentSubtask() {
			return this.#task.getParentSubtask();
		}
		async suspend(opts) {
			let cstate = __jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx);
			let task = this.#task;
			task.endFirstSlice();
			task.settleCompletion();
			let { cancellable, readyFn, releaseLock = !1 } = opts;
			if (task.deliverPendingCancel({ cancellable })) return !1;
			let reacquireLock = releaseLock && task.needsExclusiveLock() && cstate.exclusivelyLockedBy(task.id());
			reacquireLock && cstate.exclusiveRelease(task.id());
			try {
				let keepGoing = await cstate.suspendThread({
					...opts,
					cancellable: !!cancellable,
					thread: this,
					readyFn: () => cancellable && task.cancellationPending() || readyFn()
				});
				cstate.throwIfInterrupted();
				if (keepGoing && task.deliverPendingCancel({ cancellable })) return !1;
				return !!keepGoing;
			} finally {
				reacquireLock && !cstate.exclusivelyLockedBy(task.id()) && await cstate.acquireExclusiveLock(task.id());
			}
		}
		start() {
			if (this.#state !== __jcoEmbeddedRuntime$THREAD_NOT_STARTED) throw Error(`cannot start thread [${this.#id}] in state [${this.#state}]`);
			this.#state = __jcoEmbeddedRuntime$THREAD_RUNNING;
			let startFn = this.#startFn;
			this.#startFn = null;
			__jcoEmbeddedRuntime$withCurrentTaskMetaAsync(_registers, {
				threadID: this.#id,
				taskID: this.#task.id(),
				componentIdx: this.#componentIdx,
				fn: async () => {
					__jcoEmbeddedRuntime$getOrCreateAsyncState(_lookup, this.#componentIdx).throwIfInterrupted();
					return startFn();
				}
			}).then(() => {
				this.#state = __jcoEmbeddedRuntime$THREAD_COMPLETED;
				this.#task.removeThread(this);
			}).catch((err) => {
				err = __jcoEmbeddedRuntime$recordTrap(context.traps, this.#componentIdx, err);
				this.#state = __jcoEmbeddedRuntime$THREAD_COMPLETED;
				__jcoEmbeddedRuntime$debugLog("[AsyncThread#start()] spawned thread errored", {
					threadID: this.#id,
					taskID: this.#task.id(),
					componentIdx: this.#componentIdx,
					err
				});
				this.#task.setErrored(err);
				this.#task.reject(err);
				this.#task.removeThread(this);
			});
		}
	}
	return AsyncThread;
}
const __jcoEmbeddedRuntime$initializeStreams = (RepTable) => new RepTable({ target: "global stream map" });
const __jcoEmbeddedRuntime$initializeFutures = (RepTable) => new RepTable({ target: "global future map" });
const __jcoEmbeddedRuntime$decodeUtf8 = (RuntimeError, decoder, input) => {
	try {
		return decoder.decode(input);
	} catch (error) {
		if (!(error instanceof TypeError)) throw error;
		let bytes;
		try {
			bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
		} catch {
			throw error;
		}
		for (let i = 0; i < bytes.length; i++) {
			let lead = bytes[i];
			if (lead < 128) continue;
			let count = lead >= 194 && lead <= 223 ? 1 : lead >= 224 && lead <= 239 ? 2 : lead >= 240 && lead <= 244 ? 3 : -1;
			if (count < 0) throw new RuntimeError("invalid utf-8");
			for (let j = 1; j <= count; j++) {
				if (i + j >= bytes.length) throw new RuntimeError("incomplete utf-8 byte sequence");
				let byte = bytes[i + j];
				if (byte < 128 || byte > 191 || j === 1 && (lead === 224 && byte < 160 || lead === 237 && byte > 159 || lead === 240 && byte < 144 || lead === 244 && byte > 143)) throw new RuntimeError("invalid utf-8");
			}
			i += count;
		}
		throw error;
	}
};
const __jcoEmbeddedRuntime$initializeLiftVariant = () => ({ scratch: new DataView(new ArrayBuffer(8)) });
function __jcoEmbeddedRuntime$liftFlatU8(ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatU8()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length === 0) throw Error("expected at least a single i32 argument");
		val = ctx.params[0];
		ctx.params = ctx.params.slice(1);
		return [val, ctx];
	}
	if (ctx.storageLen !== void 0 && ctx.storageLen < 1) throw Error(`insufficient storage ([${ctx.storageLen}] bytes) for lift (u8 requires 1 byte)`);
	val = new DataView(ctx.memory.buffer).getUint8(ctx.storagePtr);
	ctx.storagePtr += 1;
	ctx.storageLen !== void 0 && --ctx.storageLen;
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatU16(ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatU16()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length === 0) throw Error("expected at least a single i32 argument");
		val = ctx.params[0];
		ctx.params = ctx.params.slice(1);
		return [val, ctx];
	}
	if (ctx.storageLen !== void 0 && ctx.storageLen < 2) throw Error(`insufficient storage ([${ctx.storageLen}] bytes) for lift (u16 requires 2 bytes)`);
	val = new DataView(ctx.memory.buffer).getUint16(ctx.storagePtr, !0);
	ctx.storagePtr += 2;
	ctx.storageLen !== void 0 && (ctx.storageLen -= 2);
	let rem = ctx.storagePtr % 2;
	rem !== 0 && (ctx.storagePtr += 2 - rem);
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatU32(ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatU32()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length === 0) throw Error("expected at least a single i34 argument");
		val = ctx.params[0] >>> 0;
		ctx.params = ctx.params.slice(1);
		return [val, ctx];
	}
	if (ctx.storageLen !== void 0 && ctx.storageLen < 4) throw Error(`insufficient storage ([${ctx.storageLen}] bytes) for lift (u32 requires 4 bytes)`);
	val = new DataView(ctx.memory.buffer).getUint32(ctx.storagePtr, !0);
	ctx.storagePtr += 4;
	ctx.storageLen !== void 0 && (ctx.storageLen -= 4);
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatU64(ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatU64()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length === 0) throw Error("expected at least one single i64 argument");
		if (typeof ctx.params[0] != "bigint") throw Error("expected bigint");
		val = BigInt.asUintN(64, ctx.params[0]);
		ctx.params = ctx.params.slice(1);
		return [val, ctx];
	}
	if (ctx.storageLen !== void 0 && ctx.storageLen < 8) throw Error(`insufficient storage ([${ctx.storageLen}] bytes) for lift (u64 requires 8 bytes)`);
	val = new DataView(ctx.memory.buffer).getBigUint64(ctx.storagePtr, !0);
	ctx.storagePtr += 8;
	ctx.storageLen !== void 0 && (ctx.storageLen -= 8);
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatStringAny(_context, ctx) {
	switch (ctx.stringEncoding) {
		case "utf8": return __jcoEmbeddedRuntime$liftFlatStringUTF8(_context, ctx);
		case "utf16": return __jcoEmbeddedRuntime$liftFlatStringUTF16(_context, ctx);
		case "compact-utf16": {
			let [ptr, ptrCtx] = __jcoEmbeddedRuntime$liftFlatU32(ctx);
			let [len, newCtx] = __jcoEmbeddedRuntime$liftFlatU32(ptrCtx);
			return [__jcoEmbeddedRuntime$compactUtf16Decode(_context.utf16, ctx.memory, ptr, len), newCtx];
		}
		default: throw Error(`missing/unrecognized/unsupported string encoding [${ctx.stringEncoding}]`);
	}
}
function __jcoEmbeddedRuntime$requireStringInMemory(RuntimeError, memory, offset, codeUnits, unitSize) {
	if (offset % unitSize !== 0) throw new RuntimeError("wasm trap: unaligned pointer");
	let byteLength = memory.buffer.byteLength;
	if (offset > byteLength || codeUnits < 0 || codeUnits > Math.floor((byteLength - offset) / unitSize)) throw new RuntimeError("string pointer/length out of bounds of memory");
}
function __jcoEmbeddedRuntime$liftFlatStringUTF8(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatStringUTF8()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length < 2) throw Error("expected at least two u32 arguments");
		let offset = ctx.params[0];
		typeof offset == "bigint" ? offset = Number(offset) : offset >>>= 0;
		if (!Number.isSafeInteger(offset)) throw Error("invalid offset");
		let len = ctx.params[1];
		if (!Number.isSafeInteger(len)) throw Error("invalid len");
		__jcoEmbeddedRuntime$requireStringInMemory(_context.RuntimeError, ctx.memory, offset, len, 1);
		val = __jcoEmbeddedRuntime$decodeUtf8(_context.RuntimeError, _context.utf8, new DataView(ctx.memory.buffer, offset, len));
		ctx.params = ctx.params.slice(2);
		return [val, ctx];
	}
	let rem = ctx.storagePtr % 4;
	rem !== 0 && (ctx.storagePtr += 4 - rem);
	let dv = new DataView(ctx.memory.buffer);
	let start = dv.getUint32(ctx.storagePtr, !0);
	let codeUnits = dv.getUint32(ctx.storagePtr + 4, !0);
	__jcoEmbeddedRuntime$requireStringInMemory(_context.RuntimeError, ctx.memory, start, codeUnits, 1);
	val = __jcoEmbeddedRuntime$decodeUtf8(_context.RuntimeError, _context.utf8, new Uint8Array(ctx.memory.buffer, start, codeUnits));
	ctx.storagePtr += 8;
	ctx.storageLen !== void 0 && (ctx.storageLen -= 8);
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatStringUTF16(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatStringUTF16()] args", { ctx });
	let val;
	if (ctx.useDirectParams) {
		if (ctx.params.length < 2) throw Error("expected at least two u32 arguments");
		let offset = ctx.params[0];
		typeof offset == "bigint" ? offset = Number(offset) : offset >>>= 0;
		if (!Number.isSafeInteger(offset)) throw Error("invalid offset");
		let len = ctx.params[1];
		if (!Number.isSafeInteger(len)) throw Error("invalid len");
		__jcoEmbeddedRuntime$requireStringInMemory(_context.RuntimeError, ctx.memory, offset, len, 2);
		val = _context.utf16.decode(new DataView(ctx.memory.buffer, offset, len * 2));
		ctx.params = ctx.params.slice(2);
		return [val, ctx];
	}
	let rem = ctx.storagePtr % 4;
	rem !== 0 && (ctx.storagePtr += 4 - rem);
	let dv = new DataView(ctx.memory.buffer);
	let start = dv.getUint32(ctx.storagePtr, !0);
	let codeUnits = dv.getUint32(ctx.storagePtr + 4, !0);
	__jcoEmbeddedRuntime$requireStringInMemory(_context.RuntimeError, ctx.memory, start, codeUnits, 2);
	val = _context.utf16.decode(new DataView(ctx.memory.buffer, start, codeUnits * 2));
	ctx.storagePtr += 8;
	ctx.storageLen !== void 0 && (ctx.storageLen -= 8);
	return [val, ctx];
}
function __jcoEmbeddedRuntime$liftFlatRecord(meta) {
	let { fieldMetas, size32: recordSize32, align32: recordAlign32 } = meta;
	return function liftFlatRecordInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatRecord()] args", { ctx });
		let originalPtr = ctx.storagePtr;
		let res = {};
		for (let [key, liftFn, size32, align32] of fieldMetas) {
			let fieldPtr;
			if (ctx.storagePtr !== void 0) {
				let rem = ctx.storagePtr % align32;
				rem !== 0 && (ctx.storagePtr += align32 - rem);
				fieldPtr = ctx.storagePtr;
			}
			let fieldLen;
			ctx.storageLen !== void 0 && (fieldLen = ctx.storageLen);
			let [val, newCtx] = liftFn(ctx);
			res[key] = val;
			ctx = newCtx;
			fieldPtr !== void 0 && (ctx.storagePtr = Math.max(ctx.storagePtr, fieldPtr + size32));
			fieldLen !== void 0 && (ctx.storageLen = fieldLen - size32);
		}
		originalPtr !== void 0 && (ctx.storagePtr = Math.max(ctx.storagePtr, originalPtr + recordSize32));
		if (ctx.storagePtr !== void 0) {
			let rem = ctx.storagePtr % recordAlign32;
			rem !== 0 && (ctx.storagePtr += recordAlign32 - rem);
		}
		return [res, ctx];
	};
}
function __jcoEmbeddedRuntime$liftFlatVariant(_context, meta) {
	let { caseMetas, variantSize32, variantAlign32, variantPayloadOffset32, variantFlatCount, variantPayloadFlatTypes, isEnum } = meta;
	return function liftFlatVariantInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatVariant()] args", { ctx });
		let origUseParams = ctx.useDirectParams;
		let caseIdx;
		let liftRes;
		let originalPtr = ctx.storagePtr;
		let numCases = caseMetas.length;
		if (caseMetas.length < 256) liftRes = __jcoEmbeddedRuntime$liftFlatU8(ctx);
		else if (numCases >= 256 && numCases < 65536) liftRes = __jcoEmbeddedRuntime$liftFlatU16(ctx);
		else if (numCases >= 65536 && numCases < 4294967296) liftRes = __jcoEmbeddedRuntime$liftFlatU32(ctx);
		else throw Error(`unsupported number of variant cases [${numCases}]`);
		caseIdx = liftRes[0];
		ctx = liftRes[1];
		let [tag, liftFn, , , caseFlatCount, caseFlatTypes] = caseMetas[caseIdx];
		if (variantPayloadOffset32 === void 0) throw Error("unexpectedly missing payload offset");
		originalPtr !== void 0 && (ctx.storagePtr = originalPtr + variantPayloadOffset32);
		let val;
		if (liftFn === null) {
			val = { tag };
			originalPtr !== void 0 && (ctx.storagePtr = originalPtr + variantSize32);
		} else {
			if (ctx.useDirectParams) {
				if (!variantPayloadFlatTypes || !caseFlatTypes) throw Error("missing variant flat type metadata during direct-param lift");
				let scratch = _context.scratch;
				for (let i = 0; i < caseFlatTypes.length; i++) {
					let have = variantPayloadFlatTypes[i];
					let want = caseFlatTypes[i];
					if (have === want) continue;
					let val = ctx.params[i];
					if (have === "i64" && want === "i32") ctx.params[i] = Number(BigInt.asIntN(32, val));
					else if (have === "i64" && want === "f32") {
						scratch.setInt32(0, Number(BigInt.asIntN(32, val)), !0);
						ctx.params[i] = scratch.getFloat32(0, !0);
					} else if (have === "i64" && want === "f64") {
						scratch.setBigInt64(0, val, !0);
						ctx.params[i] = scratch.getFloat64(0, !0);
					} else if (have === "i32" && want === "f32") {
						scratch.setInt32(0, val, !0);
						ctx.params[i] = scratch.getFloat32(0, !0);
					} else throw Error(`invalid variant payload coercion [${have}] -> [${want}]`);
				}
			}
			let [newVal, newCtx] = liftFn(ctx);
			val = {
				tag,
				val: newVal
			};
			ctx = newCtx;
		}
		if (origUseParams) {
			if (variantFlatCount == null) {
				__jcoEmbeddedRuntime$debugLog("[_liftFlatVariant()] variant with unknown flat count", {
					ctx,
					meta
				});
				throw Error("cannot lift variant with unknown flat count");
			}
			if (caseFlatCount == null) {
				__jcoEmbeddedRuntime$debugLog("[_liftFlatVariant()] case with unknown flat count", {
					ctx,
					meta,
					case: meta.caseMetas[caseIdx]
				});
				throw Error("cannot lift case with unknown flat count");
			}
			let remainingPayloadParams = variantFlatCount - caseFlatCount - +!isEnum;
			if (remainingPayloadParams < 0) throw Error("invalid variant flat count metadata");
			if (ctx.params.length < remainingPayloadParams) throw Error(`expected at least [${remainingPayloadParams}] remaining variant payload params, but got [${ctx.params.length}]`);
			ctx.params = ctx.params.slice(remainingPayloadParams);
		}
		if (ctx.storagePtr !== void 0) {
			let rem = ctx.storagePtr % variantAlign32;
			rem !== 0 && (ctx.storagePtr += variantAlign32 - rem);
		}
		return [val, ctx];
	};
}
function __jcoEmbeddedRuntime$liftFlatList(_context, meta) {
	let { elemLiftFn, elemSize32, elemAlign32, knownLen, typedArray } = meta;
	let listValue = typedArray === void 0 ? (values) => values : (values) => new typedArray(values);
	let readValuesAndReset = (ctx, originalPtr, originalLen, dataPtr, len) => {
		if (dataPtr < 0 || len < 0 || elemSize32 !== 0 && len > Math.floor(((1 << 28) - 1) / elemSize32) || dataPtr > ctx.memory.buffer.byteLength || elemSize32 !== 0 && len > Math.floor((ctx.memory.buffer.byteLength - dataPtr) / elemSize32)) throw new _context.RuntimeError("wasm trap: out of bounds memory access");
		if (dataPtr % elemAlign32 !== 0) throw TypeError(`list pointer [${dataPtr}] is not aligned to ${elemAlign32}`);
		ctx.storagePtr = dataPtr;
		let val;
		if (typedArray !== void 0 && (_context.littleEndian || elemSize32 === 1)) {
			ctx.storagePtr = dataPtr + len * elemSize32;
			val = new typedArray(ctx.memory.buffer.slice(dataPtr, ctx.storagePtr));
		} else {
			let values = [];
			for (let i = 0; i < len; i++) {
				let elemPtr = dataPtr + i * elemSize32;
				ctx.storagePtr = elemPtr;
				let [res, nextCtx] = elemLiftFn(ctx);
				values.push(res);
				ctx = nextCtx;
				ctx.storagePtr = Math.max(ctx.storagePtr, elemPtr + elemSize32);
			}
			val = listValue(values);
		}
		originalPtr !== null && (ctx.storagePtr = originalPtr);
		originalLen !== null && (ctx.storageLen = originalLen);
		return [val, ctx];
	};
	return function liftFlatListInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatList()] args", { ctx });
		let liftResults;
		if (knownLen !== void 0) {
			if (ctx.useDirectParams) {
				__jcoEmbeddedRuntime$debugLog("memory unexpectedly missing while lifting unknown length list", { ctx });
				liftResults = [listValue(ctx.params.slice(0, knownLen)), ctx];
				ctx.params = ctx.params.slice(knownLen);
			} else {
				if (ctx.memory === null) {
					__jcoEmbeddedRuntime$debugLog("memory unexpectedly missing while lifting known length list", {
						knownLen,
						ctx
					});
					throw Error(`memory missing while lifting known length (${knownLen}) list`);
				}
				let originalLen = ctx.storageLen;
				ctx.storageLen = knownLen * elemSize32;
				liftResults = readValuesAndReset(ctx, null, originalLen, ctx.storagePtr, knownLen);
			}
		} else if (ctx.useDirectParams) {
			let dataPtr = ctx.params[0] >>> 0;
			let len = ctx.params[1];
			ctx.params = ctx.params.slice(2);
			ctx.useDirectParams = !1;
			let originalPtr = ctx.storagePtr;
			let originalLen = ctx.storageLen;
			ctx.storageLen = len * elemSize32;
			liftResults = readValuesAndReset(ctx, originalPtr, originalLen, dataPtr, len);
			ctx.useDirectParams = !0;
		} else {
			let originalLen = ctx.storageLen;
			ctx.storageLen = 8;
			let dataPtrLiftRes = __jcoEmbeddedRuntime$liftFlatU32(ctx);
			let dataPtr = dataPtrLiftRes[0];
			ctx = dataPtrLiftRes[1];
			let lenLiftRes = __jcoEmbeddedRuntime$liftFlatU32(ctx);
			let len = lenLiftRes[0];
			ctx = lenLiftRes[1];
			let originalPtr = ctx.storagePtr;
			ctx.storagePtr = dataPtr;
			ctx.storageLen = len * elemSize32;
			liftResults = readValuesAndReset(ctx, originalPtr, originalLen, dataPtr, len);
		}
		return liftResults;
	};
}
function __jcoEmbeddedRuntime$liftFlatEnum(_context, meta) {
	meta.isEnum = !0;
	let f = __jcoEmbeddedRuntime$liftFlatVariant(_context, meta);
	return function liftFlatEnumInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatEnum()] args", { ctx });
		let res = f(ctx);
		res[0] = res[0].tag;
		return res;
	};
}
function __jcoEmbeddedRuntime$liftFlatOption(_context, meta) {
	let { payloadMaybeNull } = meta;
	let f = __jcoEmbeddedRuntime$liftFlatVariant(_context, meta);
	return function liftFlatOptionInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatOption()] args", { ctx });
		let res = f(ctx);
		if (!payloadMaybeNull) {
			let value = res[0];
			res[0] = value.tag === "none" ? void 0 : value.val;
		}
		return res;
	};
}
function __jcoEmbeddedRuntime$liftFlatResult(_context, meta) {
	let f = __jcoEmbeddedRuntime$liftFlatVariant(_context, meta);
	return function liftFlatResultInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatResult()] args", { ctx });
		let res = f(ctx);
		let value = res[0];
		"val" in value || (value.val = void 0);
		return res;
	};
}
function __jcoEmbeddedRuntime$liftFlatFlags(_context, meta) {
	let { names, align32, intSizeBytes } = meta;
	return function liftFlatFlagsInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_liftFlatFlags()] args", { ctx });
		let val = _context.asBigInt ? null : {};
		let liftRes;
		switch (intSizeBytes) {
			case 1:
				liftRes = __jcoEmbeddedRuntime$liftFlatU8(ctx);
				break;
			case 2:
				liftRes = __jcoEmbeddedRuntime$liftFlatU16(ctx);
				break;
			case 4:
				liftRes = __jcoEmbeddedRuntime$liftFlatU32(ctx);
				break;
			default: throw Error("invalid flags size");
		}
		let bits = liftRes[0];
		ctx = liftRes[1];
		if (_context.asBigInt) val = BigInt(bits >>> 0);
		else for (let name of names) {
			val[name] = (bits & 1) == 1;
			bits >>>= 1;
		}
		let rem = ctx.storagePtr % align32;
		rem !== 0 && (ctx.storagePtr += align32 - rem);
		return [val, ctx];
	};
}
function __jcoEmbeddedRuntime$liftFlatBorrow(componentTableIdx, size, memory, vals, storagePtr, storageLen) {
	__jcoEmbeddedRuntime$debugLog("[_liftFlatBorrow()] args", {
		size,
		memory,
		vals,
		storagePtr,
		storageLen
	});
	throw Error("flat lift for borrowed resources is not supported!");
}
function __jcoEmbeddedRuntime$flagsValue(context, value, names) {
	if (context.asBigInt) {
		if (typeof value != "bigint") throw TypeError("flags must be a bigint");
		if (value < 0n || value >> BigInt(names.length) !== 0n) throw TypeError("flags have extraneous bits set");
		return Number(value);
	}
	let bits = 0;
	if (typeof value == "object" && value) for (let [idx, name] of names.entries()) value[name] === !0 && (bits |= 1 << idx);
	else if (value != null) throw TypeError("only an object, undefined or null can be converted to flags");
	return bits;
}
function __jcoEmbeddedRuntime$lowerFlatBool(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatBool()] args", { ctx });
	if (!ctx.memory) throw Error("missing memory for lower");
	if (ctx.vals.length !== 1) throw Error(`unexpected number [${ctx.vals.length}] of vals (expected 1)`);
	if (_context.strict && typeof ctx.vals[0] != "boolean") throw TypeError(`invalid bool value [${ctx.vals[0]}]`);
	new DataView(ctx.memory.buffer).setUint8(ctx.storagePtr, +!!ctx.vals[0]);
	ctx.storagePtr += 1;
}
function __jcoEmbeddedRuntime$lowerFlatU8(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatU8()] args", ctx);
	if (ctx.vals.length !== 1) throw Error(`unexpected number [${ctx.vals.length}] of vals (expected 1)`);
	_context.strict && !__jcoEmbeddedRuntime$isUint8(ctx.vals[0]) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u8", ctx.vals[0]);
	if (!ctx.memory) throw Error("missing memory for lower");
	new DataView(ctx.memory.buffer).setUint8(ctx.storagePtr, ctx.vals[0]);
	ctx.storagePtr += 1;
}
function __jcoEmbeddedRuntime$lowerFlatU16(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatU16()] args", { ctx });
	if (!ctx.memory) throw Error("missing memory for lower");
	if (ctx.vals.length !== 1) throw Error(`unexpected number [${ctx.vals.length}] of vals (expected 1)`);
	let rem = ctx.storagePtr % 2;
	rem !== 0 && (ctx.storagePtr += 2 - rem);
	_context.strict && !__jcoEmbeddedRuntime$isUint16(ctx.vals[0]) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u16", ctx.vals[0]);
	new DataView(ctx.memory.buffer).setUint16(ctx.storagePtr, ctx.vals[0], !0);
	ctx.storagePtr += 2;
}
function __jcoEmbeddedRuntime$lowerFlatU32(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatU32()] args", { ctx });
	if (ctx.vals.length !== 1) throw Error(`expected single value to lower, got [${ctx.vals.length}]`);
	let rem = ctx.storagePtr % 4;
	rem !== 0 && (ctx.storagePtr += 4 - rem);
	_context.strict && !__jcoEmbeddedRuntime$isUint32(ctx.vals[0]) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u32", ctx.vals[0]);
	new DataView(ctx.memory.buffer).setUint32(ctx.storagePtr, ctx.vals[0], !0);
	ctx.storagePtr += 4;
}
function __jcoEmbeddedRuntime$lowerFlatU64(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatU64()] args", { ctx });
	if (ctx.vals.length !== 1) throw Error("unexpected number of vals");
	let rem = ctx.storagePtr % 8;
	rem !== 0 && (ctx.storagePtr += 8 - rem);
	_context.strict && !__jcoEmbeddedRuntime$isUint64(ctx.vals[0]) && __jcoEmbeddedRuntime$invalidNumericPrimitive("u64", ctx.vals[0]);
	new DataView(ctx.memory.buffer).setBigUint64(ctx.storagePtr, ctx.vals[0], !0);
	ctx.storagePtr += 8;
}
function __jcoEmbeddedRuntime$lowerFlatStringAny(_context, ctx) {
	switch (ctx.stringEncoding) {
		case "utf8": return __jcoEmbeddedRuntime$lowerFlatStringUTF8(_context.utf8, ctx);
		case "utf16": return __jcoEmbeddedRuntime$lowerFlatStringUTF16(_context.utf16, ctx);
		case "compact-utf16": {
			if (!ctx.realloc) throw Error("missing realloc during flat string lower");
			let { ptr, len } = __jcoEmbeddedRuntime$compactUtf16Encode(_context.utf16, ctx.vals[0], ctx.realloc, ctx.memory);
			let view = new DataView(ctx.memory.buffer);
			view.setUint32(ctx.storagePtr, ptr, !0);
			view.setUint32(ctx.storagePtr + 4, len, !0);
			ctx.storagePtr += 8;
			return;
		}
		default: throw Error(`missing/unrecognized/unsupported string encoding [${ctx.stringEncoding}]`);
	}
}
function __jcoEmbeddedRuntime$lowerFlatStringUTF16(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatStringUTF16()] args", { ctx });
	if (!ctx.realloc) throw Error("missing realloc during flat string lower");
	let { ptr, len } = __jcoEmbeddedRuntime$utf16Encode(_context, ctx.vals[0], ctx.realloc, ctx.memory);
	let view = new DataView(ctx.memory.buffer);
	view.setUint32(ctx.storagePtr, ptr, !0);
	view.setUint32(ctx.storagePtr + 4, len, !0);
	ctx.storagePtr += 8;
}
function __jcoEmbeddedRuntime$lowerFlatStringUTF8(_context, ctx) {
	__jcoEmbeddedRuntime$debugLog("[_lowerFlatStringUTF8()] args", ctx);
	if (!ctx.realloc) throw Error("missing realloc during flat string lower");
	let { ptr, len } = __jcoEmbeddedRuntime$utf8Encode(_context, ctx.vals[0], ctx.realloc, ctx.memory);
	let view = new DataView(ctx.memory.buffer);
	view.setUint32(ctx.storagePtr, ptr, !0);
	view.setUint32(ctx.storagePtr + 4, len, !0);
	ctx.storagePtr += 8;
}
function __jcoEmbeddedRuntime$lowerFlatRecord(meta) {
	let { fieldMetas, size32: recordSize32, align32: recordAlign32 } = meta;
	return function lowerFlatRecordInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatRecord()] args", { ctx });
		let originalPtr = ctx.storagePtr;
		let r = ctx.vals[0];
		for (let [tag, lowerFn, size32, align32] of fieldMetas) {
			let rem = ctx.storagePtr % align32;
			rem !== 0 && (ctx.storagePtr += align32 - rem);
			let fieldPtr = ctx.storagePtr;
			ctx.vals = [r[tag]];
			lowerFn(ctx);
			ctx.storagePtr = Math.max(ctx.storagePtr, fieldPtr + size32);
		}
		ctx.storagePtr = Math.max(ctx.storagePtr, originalPtr + recordSize32);
		let rem = ctx.storagePtr % recordAlign32;
		rem !== 0 && (ctx.storagePtr += recordAlign32 - rem);
	};
}
function __jcoEmbeddedRuntime$lowerFlatVariant(_context, meta) {
	let { variantSize32, variantAlign32, variantPayloadOffset32, caseMetas } = meta;
	let caseLookup = Object.create(null);
	for (let [idx, meta] of caseMetas.entries()) {
		let tag = meta[0];
		caseLookup[tag] = {
			discriminant: idx,
			meta
		};
	}
	return function lowerFlatVariantInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatVariant()] args", { ctx });
		let { tag, val } = ctx.vals[0];
		let variantCase = caseLookup[tag];
		if (!variantCase) throw Error(`missing tag [${tag}] (valid tags: ${Object.keys(caseLookup)})`);
		let [, lowerFn] = variantCase.meta;
		let originalPtr = ctx.storagePtr;
		ctx.vals = [variantCase.discriminant];
		if (caseMetas.length < 256) __jcoEmbeddedRuntime$lowerFlatU8(_context, ctx);
		else if (caseMetas.length >= 256 && caseMetas.length < 65536) __jcoEmbeddedRuntime$lowerFlatU16(_context, ctx);
		else if (caseMetas.length >= 65536 && caseMetas.length < 4294967296) __jcoEmbeddedRuntime$lowerFlatU32(_context, ctx);
		else throw Error(`unsupported number of cases [${caseMetas.length}]`);
		ctx.storagePtr = originalPtr + variantPayloadOffset32;
		ctx.vals = [val];
		lowerFn && lowerFn(ctx);
		ctx.storagePtr = Math.max(ctx.storagePtr, originalPtr + variantSize32);
		let rem = ctx.storagePtr % variantAlign32;
		rem !== 0 && (ctx.storagePtr += variantAlign32 - rem);
	};
}
function __jcoEmbeddedRuntime$lowerFlatList(_context, meta) {
	let { elemLowerFn, knownLen, size32, elemSize32, elemAlign32, typedArray } = meta;
	if (!elemLowerFn) throw TypeError("missing/invalid element lower fn for list");
	return function lowerFlatListInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatList()] args", { ctx });
		if (ctx.useDirectParams) {
			if (ctx.params.length < 2) throw Error("insufficient params left to lower list");
			let storagePtr = ctx.params[0] >>> 0;
			let elemCount = ctx.params[1];
			ctx.params = ctx.params.slice(2);
			let list = ctx.vals[0];
			if (!list) throw Error("missing direct param value");
			if (elemCount !== list.length) throw Error("list length does not match allocated storage");
			let lowerCtx = {
				storagePtr,
				memory: ctx.memory,
				stringEncoding: ctx.stringEncoding,
				componentIdx: ctx.componentIdx,
				realloc: ctx.realloc,
				lowerResource: ctx.lowerResource,
				vals: []
			};
			for (let idx = 0; idx < list.length; idx++) {
				let elemPtr = storagePtr + idx * elemSize32;
				lowerCtx.storagePtr = elemPtr;
				lowerCtx.vals = list.slice(idx, idx + 1);
				elemLowerFn(lowerCtx);
				lowerCtx.storagePtr = Math.max(lowerCtx.storagePtr, elemPtr + elemSize32);
			}
			ctx.storagePtr = lowerCtx.storagePtr;
			return;
		}
		let elems = ctx.vals[0];
		let totalSizeBytes = knownLen === void 0 ? 8 : size32 ?? elems.length * elemSize32;
		if (ctx.storageLen !== void 0 && totalSizeBytes > ctx.storageLen) throw Error("not enough storage remaining for list flat lower");
		if (knownLen === void 0) {
			if (!ctx.realloc) throw Error("missing realloc during flat string lower");
			let dataPtr = ctx.realloc(0, 0, elemAlign32, elemSize32 * elems.length);
			ctx.vals[0] = dataPtr;
			__jcoEmbeddedRuntime$lowerFlatU32(_context.numeric, ctx);
			ctx.vals[0] = elems.length;
			__jcoEmbeddedRuntime$lowerFlatU32(_context.numeric, ctx);
			let origPtr = ctx.storagePtr;
			ctx.storagePtr = dataPtr;
			if (typedArray !== void 0 && elems instanceof typedArray && (_context.littleEndian || elemSize32 === 1)) new Uint8Array(ctx.memory.buffer, dataPtr, elems.byteLength).set(new Uint8Array(elems.buffer, elems.byteOffset, elems.byteLength));
			else for (let [idx, elem] of elems.entries()) {
				let elemPtr = dataPtr + idx * elemSize32;
				ctx.storagePtr = elemPtr;
				ctx.vals = [elem];
				elemLowerFn(ctx);
				ctx.storagePtr = Math.max(ctx.storagePtr, elemPtr + elemSize32);
			}
			ctx.storagePtr = origPtr;
		} else {
			if (elems.length !== knownLen) throw TypeError(`invalid list input of length [${elems.length}], must be length [${knownLen}]`);
			let originalPtr = ctx.storagePtr;
			for (let [idx, elem] of elems.entries()) {
				let elemPtr = originalPtr + idx * elemSize32;
				ctx.storagePtr = elemPtr;
				ctx.vals = [elem];
				elemLowerFn(ctx);
				ctx.storagePtr = Math.max(ctx.storagePtr, elemPtr + elemSize32);
			}
		}
	};
}
function __jcoEmbeddedRuntime$lowerFlatTuple(meta) {
	let { elemLowerMetas, size32: tupleSize32, align32: tupleAlign32 } = meta;
	return function lowerFlatTupleInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatTuple()] args", { ctx });
		let originalPtr = ctx.storagePtr;
		let tuple = ctx.vals[0];
		for (let [idx, [lowerFn, size32, align32]] of elemLowerMetas.entries()) {
			let rem = ctx.storagePtr % align32;
			rem !== 0 && (ctx.storagePtr += align32 - rem);
			let elemPtr = ctx.storagePtr;
			ctx.vals = [tuple[idx]];
			lowerFn(ctx);
			ctx.storagePtr = Math.max(ctx.storagePtr, elemPtr + size32);
		}
		ctx.storagePtr = Math.max(ctx.storagePtr, originalPtr + tupleSize32);
		let rem = ctx.storagePtr % tupleAlign32;
		rem !== 0 && (ctx.storagePtr += tupleAlign32 - rem);
	};
}
function __jcoEmbeddedRuntime$lowerFlatFlags(_context, meta) {
	let { names, align32, intSizeBytes } = meta;
	return function lowerFlatFlagsInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatFlags()] args", { ctx });
		if (ctx.vals.length !== 1) throw Error("unexpected number of vals");
		let flagValue = __jcoEmbeddedRuntime$flagsValue(_context, ctx.vals[0], names);
		let rem = ctx.storagePtr % align32;
		rem !== 0 && (ctx.storagePtr += align32 - rem);
		let dv = new DataView(ctx.memory.buffer);
		if (intSizeBytes === 1) dv.setUint8(ctx.storagePtr, flagValue);
		else if (intSizeBytes === 2) dv.setUint16(ctx.storagePtr, flagValue, !0);
		else if (intSizeBytes === 4) dv.setUint32(ctx.storagePtr, flagValue, !0);
		else throw Error(`unrecognized flag size [${intSizeBytes} bytes]`);
		ctx.storagePtr += intSizeBytes;
	};
}
function __jcoEmbeddedRuntime$lowerFlatEnum(_context, meta) {
	let f = __jcoEmbeddedRuntime$lowerFlatVariant(_context, meta);
	return function lowerFlatEnumInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatEnum()] args", { ctx });
		let v = ctx.vals[0];
		typeof v == "object" && v && Object.keys(v).length === 2 && "tag" in v || (ctx.vals[0] = { tag: v });
		f(ctx);
	};
}
function __jcoEmbeddedRuntime$lowerFlatOption(_context, meta) {
	let { payloadMaybeNull } = meta;
	let f = __jcoEmbeddedRuntime$lowerFlatVariant(_context, meta);
	return function lowerFlatOptionInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatOption()] args", { ctx });
		let v = ctx.vals[0];
		v == null ? ctx.vals[0] = { tag: "none" } : payloadMaybeNull ? (typeof v != "object" || Object.keys(v).length !== 2 || !("tag" in v) || v.tag !== "some" && v.tag !== "none" || !("val" in v)) && (ctx.vals[0] = {
			tag: "some",
			val: v
		}) : ctx.vals[0] = {
			tag: "some",
			val: v
		};
		f(ctx);
	};
}
function __jcoEmbeddedRuntime$lowerFlatResult(_context, meta) {
	let f = __jcoEmbeddedRuntime$lowerFlatVariant(_context, meta);
	return function lowerFlatResultInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatResult()] args", { ctx });
		let v = ctx.vals[0];
		typeof v == "object" && v && Object.keys(v).length === 2 && "tag" in v && (v.tag === "ok" || v.tag === "err") && "val" in v || (ctx.vals[0] = {
			tag: "ok",
			val: v
		});
		f(ctx);
	};
}
function __jcoEmbeddedRuntime$lowerFlatOwn(_context, meta) {
	let { lowerFn, componentIdx, tableIdx } = meta;
	return function lowerFlatOwnInner(ctx) {
		__jcoEmbeddedRuntime$debugLog("[_lowerFlatOwn()] args", { ctx });
		if (ctx.componentIdx !== componentIdx) throw Error(`component index mismatch (expected [${componentIdx}], lift called from [${ctx.componentIdx}])`);
		let obj = ctx.vals[0];
		if (obj == null) throw Error("missing resource");
		let handle = ctx.lowerResource ? ctx.lowerResource(obj, tableIdx) : lowerFn(obj);
		ctx.vals[0] = handle;
		__jcoEmbeddedRuntime$lowerFlatU32(_context, ctx);
	};
}
function __jcoEmbeddedRuntime$initializeFutureValueClass(disposeSymbol) {
	var _a;
	class FutureValue {
		#start;
		#dropFn;
		#dropped = !1;
		#delivered = !1;
		#settled;
		#hideThen = 0;
		#thenFn;
		constructor(start, dropFn) {
			if (typeof start != "function") throw TypeError("future start operation must be a function");
			this.#start = start;
			this.#dropFn = dropFn;
			this.#thenFn = this.#then.bind(this);
		}
		get then() {
			return this.#hideThen === 0 ? this.#thenFn : void 0;
		}
		#read() {
			this.#settled ||= Promise.resolve().then(this.#start);
			return this.#settled;
		}
		resolveAsValue(resolve) {
			this.#hideThen++;
			try {
				resolve(this);
			} finally {
				this.#hideThen--;
			}
		}
		#deliver(resolve, value) {
			if (value instanceof _a) {
				value.resolveAsValue(resolve);
				return;
			}
			resolve(value);
		}
		#then(resolve, reject) {
			let droppedError = () => Error("future was dropped");
			return (this.#dropped ? Promise.reject(droppedError()) : this.#read()).then((box) => {
				if (this.#dropped) {
					if (typeof reject == "function") return reject(droppedError());
					throw droppedError();
				}
				this.#delivered = !0;
				return this.#deliver(resolve, box.value);
			}, reject);
		}
		[disposeSymbol]() {
			if (this.#dropped) return;
			this.#dropped = !0;
			this.#dropFn?.();
			this.#settled?.then((box) => {
				this.#delivered || __jcoEmbeddedRuntime$disposeHostValue(disposeSymbol, box.value);
			}, () => {});
		}
	}
	_a = FutureValue;
	return FutureValue;
}
const createNewCurrentImplicitThread = __jcoEmbeddedRuntime$createNewCurrentImplicitThread;
const getCurrentTask = __jcoEmbeddedRuntime$getCurrentTask;
const getCurrentThread = __jcoEmbeddedRuntime$getCurrentThread;
const _jcoInitializeAsyncSubtaskClass = __jcoEmbeddedRuntime$initializeAsyncSubtaskClass;
const _jcoInitializeAsyncTaskClass = __jcoEmbeddedRuntime$initializeAsyncTaskClass;
const _jcoInitializeAsyncThreadClass = __jcoEmbeddedRuntime$initializeAsyncThreadClass;
const _jcoInitializeCurrentComponentIdxs = __jcoEmbeddedRuntime$initializeCurrentComponentIdxs;
const _jcoInitializeCurrentTaskIds = __jcoEmbeddedRuntime$initializeCurrentTaskIds;
const _jcoInitializeCurrentTaskMayBlock = __jcoEmbeddedRuntime$initializeCurrentTaskMayBlock;
const _jcoInitializeTasksByComponent = __jcoEmbeddedRuntime$initializeTasksByComponent;
const _lowerImportBackwardsCompat = __jcoEmbeddedRuntime$lowerImportBackwardsCompat;
const _checkIdle = __jcoEmbeddedRuntime$checkIdle;
const getOrCreateAsyncState = __jcoEmbeddedRuntime$getOrCreateAsyncState;
const _guardMayLeave = __jcoEmbeddedRuntime$guardMayLeave;
const _guardTrap = __jcoEmbeddedRuntime$guardTrap;
const _jcoInitializeComponentAsyncStateClass = __jcoEmbeddedRuntime$initializeComponentAsyncStateClass;
const _jcoInitializeComponentAsyncStates = __jcoEmbeddedRuntime$initializeComponentAsyncStates;
const _jcoInitializeCoreTrapMessages = __jcoEmbeddedRuntime$initializeCoreTrapMessages;
const _jcoInitializeInstanceFlags = __jcoEmbeddedRuntime$initializeInstanceFlags;
const _jcoInitializeStoreAsyncState = __jcoEmbeddedRuntime$initializeStoreAsyncState;
const _jcoInitializeStoreTrap = __jcoEmbeddedRuntime$initializeStoreTrap;
const _postReturnTrap = __jcoEmbeddedRuntime$postReturnTrap;
const _reportTrap = __jcoEmbeddedRuntime$reportTrap;
const _stopInstance = __jcoEmbeddedRuntime$stopInstance;
const _trackHostOperation = __jcoEmbeddedRuntime$trackHostOperation;
const _whenIdle = __jcoEmbeddedRuntime$whenIdle;
const f64ToI64 = __jcoEmbeddedRuntime$f64ToI64;
const _jcoInitializeBitcast64 = __jcoEmbeddedRuntime$initializeBitcast64;
const _requireValidNumericPrimitive = __jcoEmbeddedRuntime$requireValidNumericPrimitive;
const toInt64 = __jcoEmbeddedRuntime$toInt64;
const toUint16 = __jcoEmbeddedRuntime$toUint16;
const toUint32 = __jcoEmbeddedRuntime$toUint32;
const toUint64 = __jcoEmbeddedRuntime$toUint64;
const toUint8 = __jcoEmbeddedRuntime$toUint8;
const clampGuest = __jcoEmbeddedRuntime$clampGuest;
const _clearCurrentTask = __jcoEmbeddedRuntime$clearCurrentTaskMeta;
const _debugLog = __jcoEmbeddedRuntime$debugLog;
const fetchCompile = __jcoEmbeddedRuntime$fetchCompile;
const finalizationRegistryCreate = __jcoEmbeddedRuntime$finalizationRegistryCreate;
const _getGlobalCurrentThreadMeta = __jcoEmbeddedRuntime$getCurrentTaskMeta;
const getErrorPayload = __jcoEmbeddedRuntime$getErrorPayload;
const _jcoInitializeAsyncDeterminism = __jcoEmbeddedRuntime$initializeAsyncDeterminism;
const _jcoInitializeAsyncEventCodes = __jcoEmbeddedRuntime$initializeAsyncEventCodes;
const _jcoInitializeComponentErrorClass = __jcoEmbeddedRuntime$initializeComponentErrorClass;
const _jcoInitializeComponentMemoryMap = __jcoEmbeddedRuntime$initializeComponentMemoryMap;
const _jcoInitializeEndianness = __jcoEmbeddedRuntime$initializeEndianness;
const _jcoInitializeFileCompileCache = __jcoEmbeddedRuntime$initializeFileCompileCache;
const _jcoInitializeHasOwnProperty = __jcoEmbeddedRuntime$initializeHasOwnProperty;
const _jcoInitializeRepTableClass = __jcoEmbeddedRuntime$initializeRepTableClass;
const _jcoInitializeRuntimeErrorConstructor = __jcoEmbeddedRuntime$initializeRuntimeErrorConstructor;
const _jcoInitializeSymbolCabiDispose = __jcoEmbeddedRuntime$initializeSymbolCabiDispose;
const _jcoInitializeSymbolDispose = __jcoEmbeddedRuntime$initializeSymbolDispose;
const _jcoInitializeSymbolResourceHandle = __jcoEmbeddedRuntime$initializeSymbolResourceHandle;
const _jcoInitializeSymbolResourceRep = __jcoEmbeddedRuntime$initializeSymbolResourceRep;
const _jcoInitializeTaskRegisters = __jcoEmbeddedRuntime$initializeTaskRegisters;
const _setGlobalCurrentThreadMeta = __jcoEmbeddedRuntime$setCurrentTaskMeta;
const throwInvalidBool = __jcoEmbeddedRuntime$throwInvalidBool;
const _withGlobalCurrentThreadMeta = __jcoEmbeddedRuntime$withCurrentTaskMeta;
const _jcoInitializeFutureValueClass = __jcoEmbeddedRuntime$initializeFutureValueClass;
const _jcoInitializeFutures = __jcoEmbeddedRuntime$initializeFutures;
const dataView = __jcoEmbeddedRuntime$dataView;
const emptyFunc = __jcoEmbeddedRuntime$emptyFunc;
const _jcoInitializeDataViewCache = __jcoEmbeddedRuntime$initializeDataViewCache;
const _decodeUtf8 = __jcoEmbeddedRuntime$decodeUtf8;
const _jcoInitializeLiftVariant = __jcoEmbeddedRuntime$initializeLiftVariant;
const _liftFlatBorrow = __jcoEmbeddedRuntime$liftFlatBorrow;
const _liftFlatEnum = __jcoEmbeddedRuntime$liftFlatEnum;
const _liftFlatFlags = __jcoEmbeddedRuntime$liftFlatFlags;
const _liftFlatList = __jcoEmbeddedRuntime$liftFlatList;
const _liftFlatOption = __jcoEmbeddedRuntime$liftFlatOption;
const _liftFlatRecord = __jcoEmbeddedRuntime$liftFlatRecord;
const _liftFlatResult = __jcoEmbeddedRuntime$liftFlatResult;
const _liftFlatStringAny = __jcoEmbeddedRuntime$liftFlatStringAny;
const _liftFlatU64 = __jcoEmbeddedRuntime$liftFlatU64;
const _liftFlatU8 = __jcoEmbeddedRuntime$liftFlatU8;
const _lowerFlatBool = __jcoEmbeddedRuntime$lowerFlatBool;
const _lowerFlatEnum = __jcoEmbeddedRuntime$lowerFlatEnum;
const _lowerFlatFlags = __jcoEmbeddedRuntime$lowerFlatFlags;
const _lowerFlatList = __jcoEmbeddedRuntime$lowerFlatList;
const _lowerFlatOption = __jcoEmbeddedRuntime$lowerFlatOption;
const _lowerFlatOwn = __jcoEmbeddedRuntime$lowerFlatOwn;
const _lowerFlatRecord = __jcoEmbeddedRuntime$lowerFlatRecord;
const _lowerFlatResult = __jcoEmbeddedRuntime$lowerFlatResult;
const _lowerFlatStringAny = __jcoEmbeddedRuntime$lowerFlatStringAny;
const _lowerFlatTuple = __jcoEmbeddedRuntime$lowerFlatTuple;
const _lowerFlatU32 = __jcoEmbeddedRuntime$lowerFlatU32;
const _lowerFlatU64 = __jcoEmbeddedRuntime$lowerFlatU64;
const _lowerFlatU8 = __jcoEmbeddedRuntime$lowerFlatU8;
const _lowerFlatVariant = __jcoEmbeddedRuntime$lowerFlatVariant;
const callResourceDestructor = __jcoEmbeddedRuntime$callDestructor;
const _jcoInitializeCurrentBorrows = __jcoEmbeddedRuntime$initializeCurrentBorrows;
const _jcoInitializeHandleIndexSpaces = __jcoEmbeddedRuntime$initializeHandleIndexSpaces;
const _jcoInitializeHandleTables = __jcoEmbeddedRuntime$initializeHandleTables;
const _jcoInitializeResourceScopeCounter = __jcoEmbeddedRuntime$initializeResourceScopeCounter;
const _jcoInitializeResourceScopeTasks = __jcoEmbeddedRuntime$initializeResourceScopeTasks;
const rscTableCreateOwn = __jcoEmbeddedRuntime$tableCreateOwn;
const T_FLAG = 1073741824;
const T_OWN = __jcoEmbeddedRuntime$tableOwn;
const rscTableRemove = __jcoEmbeddedRuntime$tableRemove;
const _jcoInitializeStreams = __jcoEmbeddedRuntime$initializeStreams;
const _jcoInitializeUtf16Decoder = __jcoEmbeddedRuntime$initializeUtf16Decoder;
const _jcoInitializeUtf16Encoding = __jcoEmbeddedRuntime$initializeUtf16Encoding;
const _jcoInitializeUtf8Decoder = __jcoEmbeddedRuntime$initializeUtf8Decoder;
const _jcoInitializeUtf8Encoder = __jcoEmbeddedRuntime$initializeUtf8Encoder;
const _utf8AllocateAndEncode = __jcoEmbeddedRuntime$utf8Encode;
const _jcoInitializeWaitableClass = __jcoEmbeddedRuntime$initializeWaitableClass;
export function instantiate(getCoreModule, imports, instantiateCore, options) {
	let WebAssembly = options?.shim?.globals?.WebAssembly ?? globalThis.WebAssembly;
	if (instantiateCore === void 0) {
		if (WebAssembly === void 0) throw Error("no WebAssembly implementation is available: pass instantiateCore or options.shim.globals.WebAssembly");
		instantiateCore = (module, importObject) => WebAssembly.instantiate(module, importObject);
	}
	let _jcoDataViewCacheContext = _jcoInitializeDataViewCache();
	let _jcoBitcast64Context = _jcoInitializeBitcast64();
	let _jcoStrictNumericContext = { strict: !1 };
	let TEXT_DECODER_UTF8 = _jcoInitializeUtf8Decoder();
	let TEXT_ENCODER_UTF8 = _jcoInitializeUtf8Encoder();
	let HANDLE_INDEX_SPACES = _jcoInitializeHandleIndexSpaces();
	let RESOURCE_SCOPE_TASKS = _jcoInitializeResourceScopeTasks();
	let _jcoResourceRemoveContext = {
		RuntimeError: WebAssembly.RuntimeError,
		indexSpaces: HANDLE_INDEX_SPACES,
		scopeTasks: RESOURCE_SCOPE_TASKS
	};
	let _jcoCurrentBorrowContext = _jcoInitializeCurrentBorrows();
	let CURRENT_TASK_META = _jcoInitializeTaskRegisters();
	let ASYNC_STATE = _jcoInitializeComponentAsyncStates();
	let Waitable = _jcoInitializeWaitableClass();
	let _jcoResourceTableGetContext = { RuntimeError: WebAssembly.RuntimeError };
	let RepTable = _jcoInitializeRepTableClass(_jcoResourceTableGetContext);
	let INSTANCE_FLAGS = _jcoInitializeInstanceFlags();
	let STORE_TRAP = _jcoInitializeStoreTrap(options?.onTrap ?? null);
	let CORE_TRAP_MESSAGES = _jcoInitializeCoreTrapMessages({
		unreachable: "wasm trap: wasm `unreachable` instruction executed",
		"memory access out of bounds": "wasm trap: out of bounds memory access",
		"divide by zero": "wasm trap: integer divide by zero",
		"remainder by zero": "wasm trap: integer divide by zero",
		"divide result unrepresentable": "wasm trap: integer overflow",
		"float unrepresentable in integer range": "wasm trap: invalid conversion to integer",
		"table index is out of bounds": "wasm trap: undefined element: out of bounds table access",
		"function signature mismatch": "wasm trap: indirect call type mismatch",
		"call stack exhausted": "wasm trap: call stack exhausted"
	});
	let _jcoComponentNormalizeTrapContext = {
		RuntimeError: WebAssembly.RuntimeError,
		messages: CORE_TRAP_MESSAGES
	};
	let STORE_ASYNC_STATE = _jcoInitializeStoreAsyncState();
	let _jcoComponentDeadlockContext = {
		RuntimeError: WebAssembly.RuntimeError,
		storeTrap: STORE_TRAP,
		storeAsyncState: STORE_ASYNC_STATE,
		asyncState: ASYNC_STATE
	};
	let _jcoComponentStateLookupContext = {
		asyncState: ASYNC_STATE,
		ComponentAsyncState: _jcoInitializeComponentAsyncStateClass({
			RuntimeError: WebAssembly.RuntimeError,
			RepTable,
			indexSpaces: HANDLE_INDEX_SPACES,
			instanceFlags: INSTANCE_FLAGS,
			storeTrap: STORE_TRAP,
			normalization: _jcoComponentNormalizeTrapContext,
			cannotEnter: "wasm trap: cannot enter component instance",
			deadlock: _jcoComponentDeadlockContext,
			Waitable,
			reportTrap: (err) => _reportTrap(_jcoComponentReportTrapContext, err),
			checkIdle: () => _checkIdle(_jcoComponentIdleContext)
		})
	};
	let GLOBAL_COMPONENT_MEMORY_MAP = _jcoInitializeComponentMemoryMap();
	let symbolDispose = _jcoInitializeSymbolDispose();
	let AsyncSubtask = _jcoInitializeAsyncSubtaskClass({
		RuntimeError: WebAssembly.RuntimeError,
		lookup: _jcoComponentStateLookupContext,
		memories: GLOBAL_COMPONENT_MEMORY_MAP,
		disposeSymbol: symbolDispose
	});
	let _jcoComponentPostReturnTrapContext = {
		RuntimeError: WebAssembly.RuntimeError,
		lookup: _jcoComponentStateLookupContext,
		stackOverflow: "wasm trap: call stack exhausted",
		uncaughtException: "wasm trap: uncaught exception propagated out of component"
	};
	let _jcoComponentRecordTrapContext = {
		RuntimeError: WebAssembly.RuntimeError,
		registers: CURRENT_TASK_META,
		lookup: _jcoComponentStateLookupContext
	};
	let WebAssemblyRuntimeError = _jcoInitializeRuntimeErrorConstructor(WebAssembly);
	let ASYNC_EVENT_CODE = _jcoInitializeAsyncEventCodes();
	let ASYNC_DETERMINISM = _jcoInitializeAsyncDeterminism("random");
	let _jcoResourceScopeCounterContext = _jcoInitializeResourceScopeCounter();
	let ASYNC_TASKS_BY_COMPONENT_IDX = _jcoInitializeTasksByComponent();
	let ASYNC_CURRENT_TASK_IDS = _jcoInitializeCurrentTaskIds();
	let ASYNC_CURRENT_COMPONENT_IDXS = _jcoInitializeCurrentComponentIdxs();
	let _jcoTaskClearContext = {
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX,
		taskIds: ASYNC_CURRENT_TASK_IDS,
		componentIdxs: ASYNC_CURRENT_COMPONENT_IDXS,
		checkIdle: () => _checkIdle(_jcoComponentIdleContext)
	};
	let FutureValue = _jcoInitializeFutureValueClass(symbolDispose);
	let AsyncTask = _jcoInitializeAsyncTaskClass({
		RuntimeError: WebAssemblyRuntimeError,
		postReturn: _jcoComponentPostReturnTrapContext,
		traps: _jcoComponentRecordTrapContext,
		AsyncSubtask,
		Waitable,
		lookup: _jcoComponentStateLookupContext,
		events: ASYNC_EVENT_CODE,
		determinism: ASYNC_DETERMINISM,
		scopeCounter: _jcoResourceScopeCounterContext,
		scopeTasks: RESOURCE_SCOPE_TASKS,
		storeTrap: STORE_TRAP,
		clearing: _jcoTaskClearContext,
		registers: CURRENT_TASK_META,
		FutureValue
	});
	let _jcoThreadLookupContext = {
		lookup: _jcoComponentStateLookupContext,
		registers: CURRENT_TASK_META
	};
	let _jcoTaskCreateContext = {
		AsyncTask,
		AsyncThread: _jcoInitializeAsyncThreadClass({
			lookup: _jcoComponentStateLookupContext,
			registers: CURRENT_TASK_META,
			traps: _jcoComponentRecordTrapContext
		}),
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX,
		taskIds: ASYNC_CURRENT_TASK_IDS,
		componentIdxs: ASYNC_CURRENT_COMPONENT_IDXS
	};
	let _jcoResourceDestructorContext = {
		storeTrap: STORE_TRAP,
		registers: CURRENT_TASK_META,
		creation: _jcoTaskCreateContext
	};
	let _jcoTaskLookupContext = {
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX,
		registers: CURRENT_TASK_META
	};
	let _jcoComponentMayLeaveContext = {
		RuntimeError: WebAssembly.RuntimeError,
		instanceFlags: INSTANCE_FLAGS
	};
	let _jcoTaskCompatImportContext = {
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX,
		registers: CURRENT_TASK_META,
		lookup: _jcoComponentStateLookupContext,
		creation: _jcoTaskCreateContext,
		mayLeave: _jcoComponentMayLeaveContext,
		events: ASYNC_EVENT_CODE
	};
	let CURRENT_TASK_MAY_BLOCK = _jcoInitializeCurrentTaskMayBlock(WebAssembly !== void 0 && { Global: WebAssembly.Global });
	let _jcoLiftStringContext = {
		RuntimeError: WebAssemblyRuntimeError,
		utf8: TEXT_DECODER_UTF8,
		utf16: _jcoInitializeUtf16Decoder()
	};
	let isLE = _jcoInitializeEndianness();
	let _jcoLiftListContext = {
		RuntimeError: WebAssemblyRuntimeError,
		littleEndian: isLE
	};
	let _jcoLiftFlagsContext = { asBigInt: !1 };
	let _jcoLiftVariantContext = _jcoInitializeLiftVariant();
	let _jcoLowerStringContext = {
		utf8: TEXT_ENCODER_UTF8,
		utf16: _jcoInitializeUtf16Encoding()
	};
	let _jcoLowerListContext = {
		numeric: _jcoStrictNumericContext,
		littleEndian: isLE
	};
	let STREAMS = _jcoInitializeStreams(RepTable);
	let FUTURES = _jcoInitializeFutures(RepTable);
	let _jcoComponentStopContext = {
		RuntimeError: WebAssembly.RuntimeError,
		storeTrap: STORE_TRAP,
		storeAsyncState: STORE_ASYNC_STATE,
		asyncState: ASYNC_STATE,
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX,
		symbolDispose,
		RepTable,
		channels: [STREAMS, FUTURES]
	};
	let _jcoComponentIdleContext = {
		storeTrap: STORE_TRAP,
		storeAsyncState: STORE_ASYNC_STATE,
		tasks: ASYNC_TASKS_BY_COMPONENT_IDX
	};
	let _jcoComponentReportTrapContext = {
		RuntimeError: WebAssembly.RuntimeError,
		storeTrap: STORE_TRAP,
		normalization: _jcoComponentNormalizeTrapContext
	};
	let _jcoComponentHostOperationContext = {
		RuntimeError: WebAssembly.RuntimeError,
		storeTrap: STORE_TRAP,
		storeAsyncState: STORE_ASYNC_STATE,
		asyncState: ASYNC_STATE,
		symbolDispose
	};
	let _jcoFetchCompileContext = {
		WebAssembly,
		nodejsCompat: !0,
		fileCache: _jcoInitializeFileCompileCache(!0)
	};
	let symbolCabiDispose = _jcoInitializeSymbolCabiDispose();
	let symbolRscHandle = _jcoInitializeSymbolResourceHandle();
	let symbolRscRep = _jcoInitializeSymbolResourceRep();
	let HANDLE_TABLES = _jcoInitializeHandleTables();
	let ComponentError = _jcoInitializeComponentErrorClass();
	let hasOwnProperty = _jcoInitializeHasOwnProperty();
	WebAssembly.RuntimeError;
	getCoreModule ||= (name) => fetchCompile(_jcoFetchCompileContext, new URL("./" + name, import.meta.url));
	let module0 = getCoreModule("tinybrowser.core.wasm");
	Promise.resolve(module0).catch(() => {});
	let module1 = getCoreModule("tinybrowser.core2.wasm");
	Promise.resolve(module1).catch(() => {});
	let module2 = getCoreModule("tinybrowser.core3.wasm");
	Promise.resolve(module2).catch(() => {});
	let { cancelFetch, startFetch, userPrompt } = imports["tinybrowser:browser/host"];
	if (cancelFetch === void 0) {
		let err = Error("unexpectedly undefined instance import 'cancelFetch', was 'cancelFetch' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (startFetch === void 0) {
		let err = Error("unexpectedly undefined instance import 'startFetch', was 'startFetch' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (userPrompt === void 0) {
		let err = Error("unexpectedly undefined instance import 'userPrompt', was 'userPrompt' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getEnvironment } = imports["wasi:cli/environment"];
	if (getEnvironment === void 0) {
		let err = Error("unexpectedly undefined instance import 'getEnvironment', was 'getEnvironment' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { exit, exitWithCode } = imports["wasi:cli/exit"];
	if (exit === void 0) {
		let err = Error("unexpectedly undefined instance import 'exit', was 'exit' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (exitWithCode === void 0) {
		let err = Error("unexpectedly undefined instance import 'exitWithCode', was 'exitWithCode' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getStderr } = imports["wasi:cli/stderr"];
	if (getStderr === void 0) {
		let err = Error("unexpectedly undefined instance import 'getStderr', was 'getStderr' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getStdin } = imports["wasi:cli/stdin"];
	if (getStdin === void 0) {
		let err = Error("unexpectedly undefined instance import 'getStdin', was 'getStdin' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getStdout } = imports["wasi:cli/stdout"];
	if (getStdout === void 0) {
		let err = Error("unexpectedly undefined instance import 'getStdout', was 'getStdout' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { TerminalInput } = imports["wasi:cli/terminal-input"];
	if (TerminalInput === void 0) {
		let err = Error("unexpectedly undefined instance import 'TerminalInput', was 'TerminalInput' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { TerminalOutput } = imports["wasi:cli/terminal-output"];
	if (TerminalOutput === void 0) {
		let err = Error("unexpectedly undefined instance import 'TerminalOutput', was 'TerminalOutput' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getTerminalStderr } = imports["wasi:cli/terminal-stderr"];
	if (getTerminalStderr === void 0) {
		let err = Error("unexpectedly undefined instance import 'getTerminalStderr', was 'getTerminalStderr' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getTerminalStdin } = imports["wasi:cli/terminal-stdin"];
	if (getTerminalStdin === void 0) {
		let err = Error("unexpectedly undefined instance import 'getTerminalStdin', was 'getTerminalStdin' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getTerminalStdout } = imports["wasi:cli/terminal-stdout"];
	if (getTerminalStdout === void 0) {
		let err = Error("unexpectedly undefined instance import 'getTerminalStdout', was 'getTerminalStdout' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { now, subscribeDuration } = imports["wasi:clocks/monotonic-clock"];
	if (now === void 0) {
		let err = Error("unexpectedly undefined instance import 'now', was 'now' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (subscribeDuration === void 0) {
		let err = Error("unexpectedly undefined instance import 'subscribeDuration', was 'subscribeDuration' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { now: now$1 } = imports["wasi:clocks/wall-clock"];
	if (now$1 === void 0) {
		let err = Error("unexpectedly undefined instance import 'now$1', was 'now' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getDirectories } = imports["wasi:filesystem/preopens"];
	if (getDirectories === void 0) {
		let err = Error("unexpectedly undefined instance import 'getDirectories', was 'getDirectories' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { Descriptor } = imports["wasi:filesystem/types"];
	if (Descriptor === void 0) {
		let err = Error("unexpectedly undefined instance import 'Descriptor', was 'Descriptor' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { Error: Error$1 } = imports["wasi:io/error"];
	if (Error$1 === void 0) {
		let err = Error("unexpectedly undefined instance import 'Error$1', was 'Error' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { Pollable, poll } = imports["wasi:io/poll"];
	if (Pollable === void 0) {
		let err = Error("unexpectedly undefined instance import 'Pollable', was 'Pollable' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (poll === void 0) {
		let err = Error("unexpectedly undefined instance import 'poll', was 'poll' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { InputStream, OutputStream } = imports["wasi:io/streams"];
	if (InputStream === void 0) {
		let err = Error("unexpectedly undefined instance import 'InputStream', was 'InputStream' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (OutputStream === void 0) {
		let err = Error("unexpectedly undefined instance import 'OutputStream', was 'OutputStream' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { insecureSeed } = imports["wasi:random/insecure-seed"];
	if (insecureSeed === void 0) {
		let err = Error("unexpectedly undefined instance import 'insecureSeed', was 'insecureSeed' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let { getRandomBytes, getRandomU64 } = imports["wasi:random/random"];
	if (getRandomBytes === void 0) {
		let err = Error("unexpectedly undefined instance import 'getRandomBytes', was 'getRandomBytes' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	if (getRandomU64 === void 0) {
		let err = Error("unexpectedly undefined instance import 'getRandomU64', was 'getRandomU64' available at instantiation?");
		console.error("ERROR:", err.toString());
		throw err;
	}
	let gen = (function* _initGenerator() {
		let instanceFlags0 = new WebAssembly.Global({
			value: "i32",
			mutable: !0
		}, 1);
		INSTANCE_FLAGS.set(0, instanceFlags0);
		let exports0;
		let _trampoline1 = function(arg0) {
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"cancel-fetch\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "cancelFetch",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => cancelFetch(BigInt.asUintN(64, BigInt(arg0))))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"cancel-fetch\"][Instruction::Return]", {
				funcName: "cancel-fetch",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline1.fnName = "tinybrowser:browser/host@0.9.0#cancelFetch";
		let _trampoline6 = function() {
			_debugLog("[iface=\"wasi:random/random@0.2.12\", function=\"get-random-u64\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getRandomU64",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getRandomU64())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"wasi:random/random@0.2.12\", function=\"get-random-u64\"][Instruction::Return]", {
				funcName: "get-random-u64",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([toUint64(_jcoStrictNumericContext, ret)]);
			task.exit();
			return toUint64(_jcoStrictNumericContext, ret);
		};
		_trampoline6.fnName = "wasi:random/random@0.2.12#getRandomU64";
		let _trampoline14 = function(arg0) {
			let variant0;
			switch (arg0) {
				case 0:
					variant0 = {
						tag: "ok",
						val: void 0
					};
					break;
				case 1:
					variant0 = {
						tag: "err",
						val: void 0
					};
					break;
				default: throw TypeError("invalid variant discriminant for expected");
			}
			_debugLog("[iface=\"wasi:cli/exit@0.2.12\", function=\"exit\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "exit",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => exit(variant0))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"wasi:cli/exit@0.2.12\", function=\"exit\"][Instruction::Return]", {
				funcName: "exit",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline14.fnName = "wasi:cli/exit@0.2.12#exit";
		let _trampoline15 = function(arg0) {
			_debugLog("[iface=\"wasi:cli/exit@0.2.12\", function=\"exit-with-code\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "exitWithCode",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => exitWithCode(clampGuest(arg0, 0, 255)))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"wasi:cli/exit@0.2.12\", function=\"exit-with-code\"][Instruction::Return]", {
				funcName: "exit-with-code",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline15.fnName = "wasi:cli/exit@0.2.12#exitWithCode";
		let handleTable0 = [T_FLAG, 0];
		handleTable0._createdReps = new Set();
		handleTable0._componentIdx = 0;
		let captureTable0 = new Map();
		let captureCnt0 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable0,
			captures: captureTable0
		});
		HANDLE_TABLES[0] = handleTable0;
		let _trampoline16 = function(arg0) {
			var handle1 = arg0;
			var rep2 = handleTable0[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable0.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Pollable.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/poll@0.2.12\", function=\"[method]pollable.block\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "block",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.block())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			_debugLog("[iface=\"wasi:io/poll@0.2.12\", function=\"[method]pollable.block\"][Instruction::Return]", {
				funcName: "[method]pollable.block",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline16.fnName = "wasi:io/poll@0.2.12#block";
		let handleTable2 = [T_FLAG, 0];
		handleTable2._createdReps = new Set();
		handleTable2._componentIdx = 0;
		let captureTable2 = new Map();
		let captureCnt2 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable2,
			captures: captureTable2
		});
		HANDLE_TABLES[2] = handleTable2;
		let _trampoline17 = function(arg0) {
			var handle1 = arg0;
			var rep2 = handleTable2[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable2.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(InputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]input-stream.subscribe\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "subscribe",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.subscribe())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			if (!(ret instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
			var handle3 = ret[symbolRscHandle];
			if (!handle3) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt0) >>> 0;
				captureTable0.set(rep, ret);
				handle3 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]input-stream.subscribe\"][Instruction::Return]", {
				funcName: "[method]input-stream.subscribe",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle3]);
			task.exit();
			return handle3;
		};
		_trampoline17.fnName = "wasi:io/streams@0.2.12#subscribe";
		let handleTable3 = [T_FLAG, 0];
		handleTable3._createdReps = new Set();
		handleTable3._componentIdx = 0;
		let captureTable3 = new Map();
		let captureCnt3 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable3,
			captures: captureTable3
		});
		HANDLE_TABLES[3] = handleTable3;
		let _trampoline18 = function(arg0) {
			var handle1 = arg0;
			var rep2 = handleTable3[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable3.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(OutputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.subscribe\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "subscribe",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.subscribe())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			if (!(ret instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
			var handle3 = ret[symbolRscHandle];
			if (!handle3) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt0) >>> 0;
				captureTable0.set(rep, ret);
				handle3 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.subscribe\"][Instruction::Return]", {
				funcName: "[method]output-stream.subscribe",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle3]);
			task.exit();
			return handle3;
		};
		_trampoline18.fnName = "wasi:io/streams@0.2.12#subscribe";
		let _trampoline19 = function() {
			_debugLog("[iface=\"wasi:cli/stdin@0.2.12\", function=\"get-stdin\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getStdin",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getStdin())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			if (!(ret instanceof InputStream)) throw TypeError("Resource error: Not a valid \"InputStream\" resource.");
			var handle0 = ret[symbolRscHandle];
			if (!handle0) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt2) >>> 0;
				captureTable2.set(rep, ret);
				handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable2, rep);
			}
			_debugLog("[iface=\"wasi:cli/stdin@0.2.12\", function=\"get-stdin\"][Instruction::Return]", {
				funcName: "get-stdin",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle0]);
			task.exit();
			return handle0;
		};
		_trampoline19.fnName = "wasi:cli/stdin@0.2.12#getStdin";
		let _trampoline20 = function() {
			_debugLog("[iface=\"wasi:cli/stdout@0.2.12\", function=\"get-stdout\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getStdout",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getStdout())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			if (!(ret instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
			var handle0 = ret[symbolRscHandle];
			if (!handle0) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt3) >>> 0;
				captureTable3.set(rep, ret);
				handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
			}
			_debugLog("[iface=\"wasi:cli/stdout@0.2.12\", function=\"get-stdout\"][Instruction::Return]", {
				funcName: "get-stdout",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle0]);
			task.exit();
			return handle0;
		};
		_trampoline20.fnName = "wasi:cli/stdout@0.2.12#getStdout";
		let _trampoline21 = function() {
			_debugLog("[iface=\"wasi:cli/stderr@0.2.12\", function=\"get-stderr\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getStderr",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getStderr())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			if (!(ret instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
			var handle0 = ret[symbolRscHandle];
			if (!handle0) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt3) >>> 0;
				captureTable3.set(rep, ret);
				handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
			}
			_debugLog("[iface=\"wasi:cli/stderr@0.2.12\", function=\"get-stderr\"][Instruction::Return]", {
				funcName: "get-stderr",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle0]);
			task.exit();
			return handle0;
		};
		_trampoline21.fnName = "wasi:cli/stderr@0.2.12#getStderr";
		let _trampoline22 = function() {
			_debugLog("[iface=\"wasi:clocks/monotonic-clock@0.2.12\", function=\"now\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "now",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => now())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"wasi:clocks/monotonic-clock@0.2.12\", function=\"now\"][Instruction::Return]", {
				funcName: "now",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([toUint64(_jcoStrictNumericContext, ret)]);
			task.exit();
			return toUint64(_jcoStrictNumericContext, ret);
		};
		_trampoline22.fnName = "wasi:clocks/monotonic-clock@0.2.12#now";
		let _trampoline23 = function(arg0) {
			_debugLog("[iface=\"wasi:clocks/monotonic-clock@0.2.12\", function=\"subscribe-duration\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "subscribeDuration",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => subscribeDuration(BigInt.asUintN(64, BigInt(arg0))))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			if (!(ret instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
			var handle0 = ret[symbolRscHandle];
			if (!handle0) {
				let rep = (ret[symbolRscRep] ?? ++captureCnt0) >>> 0;
				captureTable0.set(rep, ret);
				handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
			}
			_debugLog("[iface=\"wasi:clocks/monotonic-clock@0.2.12\", function=\"subscribe-duration\"][Instruction::Return]", {
				funcName: "subscribe-duration",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([handle0]);
			task.exit();
			return handle0;
		};
		_trampoline23.fnName = "wasi:clocks/monotonic-clock@0.2.12#subscribeDuration";
		let exports1;
		let memory0;
		let realloc0;
		let _trampoline24 = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7, arg8, arg9, arg10, arg11, arg12, arg13) {
			var ptr0 = arg2 >>> 0 >>> 0;
			var len0 = arg3 >>> 0;
			if (ptr0 > memory0.buffer.byteLength || len0 > Math.floor((memory0.buffer.byteLength - ptr0) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result0 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr0, len0));
			var ptr1 = arg4 >>> 0 >>> 0;
			var len1 = arg5 >>> 0;
			if (ptr1 > memory0.buffer.byteLength || len1 > Math.floor((memory0.buffer.byteLength - ptr1) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result1 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr1, len1));
			var len4 = arg7;
			var base4 = arg6 >>> 0 >>> 0;
			if (base4 < 0 || len4 < 0 || len4 > 16777215 || base4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - base4) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
			if (base4 % 4 != 0) throw TypeError(`list pointer [${base4}] is not aligned to 4`);
			var result4 = [];
			for (let i = 0; i < len4; i++) {
				let base = base4 + i * 16;
				var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
				var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
				if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
				var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
				var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
				var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
				if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
				var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
				result4.push({
					name: result2,
					value: result3
				});
			}
			let variant6;
			switch (arg8) {
				case 0:
					variant6 = void 0;
					break;
				case 1:
					var ptr5 = arg9 >>> 0 >>> 0;
					var len5 = arg10;
					if (ptr5 < 0 || len5 < 0 || len5 > 268435455 || ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
					if (ptr5 % 1 != 0) throw TypeError(`list pointer [${ptr5}] is not aligned to 1`);
					variant6 = new Uint8Array(memory0.buffer.slice(ptr5, ptr5 + len5 * 1));
					break;
				default: throw TypeError("invalid variant discriminant for option");
			}
			let variant7;
			switch (arg11) {
				case 0:
					variant7 = void 0;
					break;
				case 1:
					variant7 = BigInt.asUintN(64, BigInt(arg12));
					break;
				default: throw TypeError("invalid variant discriminant for option");
			}
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"start-fetch\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "startFetch",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => startFetch({
						id: BigInt.asUintN(64, BigInt(arg0)),
						owner: BigInt.asUintN(64, BigInt(arg1)),
						method: result0,
						url: result1,
						headers: result4,
						body: variant6,
						timeoutMs: variant7,
						maxBodyBytes: BigInt.asUintN(64, BigInt(arg13))
					}))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"start-fetch\"][Instruction::Return]", {
				funcName: "start-fetch",
				paramCount: 1,
				async: !1,
				postReturn: !1
			});
			task.resolve([+!!ret]);
			task.exit();
			return +!!ret;
		};
		_trampoline24.fnName = "tinybrowser:browser/host@0.9.0#startFetch";
		let _trampoline25 = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6, arg7) {
			let enum0;
			switch (arg1) {
				case 0:
					enum0 = "alert";
					break;
				case 1:
					enum0 = "confirm";
					break;
				case 2:
					enum0 = "prompt";
					break;
				default: throw TypeError("invalid discriminant specified for PromptKind");
			}
			var ptr1 = arg2 >>> 0 >>> 0;
			var len1 = arg3 >>> 0;
			if (ptr1 > memory0.buffer.byteLength || len1 > Math.floor((memory0.buffer.byteLength - ptr1) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result1 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr1, len1));
			let variant3;
			switch (arg4) {
				case 0:
					variant3 = void 0;
					break;
				case 1:
					var ptr2 = arg5 >>> 0 >>> 0;
					var len2 = arg6 >>> 0;
					if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
					variant3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
					break;
				default: throw TypeError("invalid variant discriminant for option");
			}
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"user-prompt\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "userPrompt",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => userPrompt(BigInt.asUintN(64, BigInt(arg0)), enum0, result1, variant3))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var variant6 = ret;
			switch (variant6.tag) {
				case "accepted": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg7 >>> 0) + 0, 0, !0);
					var variant5 = e;
					if (variant5 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg7 >>> 0) + 4, 0, !0);
					else {
						let e = variant5;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg7 >>> 0) + 4, 1, !0);
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr4 = encodeRes.ptr;
						var len4 = encodeRes.len;
						dataView(_jcoDataViewCacheContext, memory0).setUint32((arg7 >>> 0) + 12, len4, !0);
						dataView(_jcoDataViewCacheContext, memory0).setUint32((arg7 >>> 0) + 8, ptr4, !0);
					}
					break;
				}
				case "dismissed":
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg7 >>> 0) + 0, 1, !0);
					break;
				default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant6.tag)}\` (received \`${variant6}\`) specified for \`PromptOutcome\``);
			}
			_debugLog("[iface=\"tinybrowser:browser/host@0.9.0\", function=\"user-prompt\"][Instruction::Return]", {
				funcName: "user-prompt",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline25.fnName = "tinybrowser:browser/host@0.9.0#userPrompt";
		let _trampoline26 = function(arg0) {
			_debugLog("[iface=\"wasi:random/insecure-seed@0.2.12\", function=\"insecure-seed\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "insecureSeed",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => insecureSeed())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var [tuple0_0, tuple0_1] = ret;
			dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg0 >>> 0) + 0, toUint64(_jcoStrictNumericContext, tuple0_0), !0);
			dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg0 >>> 0) + 8, toUint64(_jcoStrictNumericContext, tuple0_1), !0);
			_debugLog("[iface=\"wasi:random/insecure-seed@0.2.12\", function=\"insecure-seed\"][Instruction::Return]", {
				funcName: "insecure-seed",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline26.fnName = "wasi:random/insecure-seed@0.2.12#insecureSeed";
		let _trampoline27 = function(arg0, arg1, arg2) {
			var len3 = arg1;
			var base3 = arg0 >>> 0 >>> 0;
			if (base3 < 0 || len3 < 0 || len3 > 67108863 || base3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - base3) / 4)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
			if (base3 % 4 != 0) throw TypeError(`list pointer [${base3}] is not aligned to 4`);
			var result3 = [];
			for (let i = 0; i < len3; i++) {
				let base = base3 + i * 4;
				var handle1 = dataView(_jcoDataViewCacheContext, memory0).getInt32(base + 0, !0);
				var rep2 = handleTable0[(handle1 << 1) + 1] % T_OWN;
				var rsc0 = captureTable0.get(rep2);
				if (!rsc0) {
					rsc0 = Object.create(Pollable.prototype);
					Object.defineProperty(rsc0, symbolRscHandle, {
						writable: !0,
						value: handle1
					});
					Object.defineProperty(rsc0, symbolRscRep, {
						writable: !0,
						value: rep2
					});
				}
				_jcoCurrentBorrowContext.borrows.push(rsc0);
				result3.push(rsc0);
			}
			_debugLog("[iface=\"wasi:io/poll@0.2.12\", function=\"poll\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "poll",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => poll(result3))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var val4 = ret;
			var len4 = val4.length;
			var ptr4 = ((...args) => {
				let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
				let previousMayLeave = state.mayLeave;
				let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
				let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
				let previousStorage = thread?.storage;
				thread && (thread.storage = [0, 0]);
				state.mayLeave = !1;
				let restore = () => {
					state.mayLeave = previousMayLeave;
					thread && (thread.storage = previousStorage);
				};
				let result;
				try {
					result = realloc0(...args);
				} catch (err) {
					restore();
					throw err;
				}
				if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
				restore();
				return result;
			})(0, 0, 4, len4 * 4);
			ptr4 >>>= 0;
			if (ptr4 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
			if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 4)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
			let valData4;
			let valLenBytes4 = len4 * 4;
			if (Array.isArray(val4)) {
				let offset = 0;
				let dv4 = new DataView(memory0.buffer);
				for (let v of val4) {
					_requireValidNumericPrimitive.bind(null, "u32")(v);
					dv4.setUint32(ptr4 + offset, v, !0);
					offset += 4;
				}
			} else {
				valData4 = new Uint8Array(val4.buffer || val4, val4.byteOffset, valLenBytes4);
				new Uint8Array(memory0.buffer, ptr4, valLenBytes4).set(valData4);
			}
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg2 >>> 0) + 4, len4, !0);
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg2 >>> 0) + 0, ptr4, !0);
			_debugLog("[iface=\"wasi:io/poll@0.2.12\", function=\"poll\"][Instruction::Return]", {
				funcName: "poll",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline27.fnName = "wasi:io/poll@0.2.12#poll";
		let handleTable1 = [T_FLAG, 0];
		handleTable1._createdReps = new Set();
		handleTable1._componentIdx = 0;
		let captureTable1 = new Map();
		let captureCnt1 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable1,
			captures: captureTable1
		});
		HANDLE_TABLES[1] = handleTable1;
		let _trampoline28 = function(arg0, arg1, arg2) {
			var handle1 = arg0;
			var rep2 = handleTable2[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable2.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(InputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]input-stream.read\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "read",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.read(BigInt.asUintN(64, BigInt(arg1))))
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant7 = ret;
			switch (variant7.tag) {
				case "ok": {
					let e = variant7.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 0, !0);
					var val4 = e;
					var len4 = Array.isArray(val4) ? val4.length : val4.byteLength;
					var ptr4 = ((...args) => {
						let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						let previousMayLeave = state.mayLeave;
						let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
						let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
						let previousStorage = thread?.storage;
						thread && (thread.storage = [0, 0]);
						state.mayLeave = !1;
						let restore = () => {
							state.mayLeave = previousMayLeave;
							thread && (thread.storage = previousStorage);
						};
						let result;
						try {
							result = realloc0(...args);
						} catch (err) {
							restore();
							throw err;
						}
						if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
						restore();
						return result;
					})(0, 0, 1, len4 * 1);
					ptr4 >>>= 0;
					if (ptr4 % 1 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
					if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
					let valData4;
					let valLenBytes4 = len4 * 1;
					if (Array.isArray(val4)) {
						let offset = 0;
						let dv4 = new DataView(memory0.buffer);
						for (let v of val4) {
							_requireValidNumericPrimitive.bind(null, "u8")(v);
							dv4.setUint8(ptr4 + offset, v, !0);
							offset += 1;
						}
					} else {
						valData4 = new Uint8Array(val4.buffer || val4, val4.byteOffset, valLenBytes4);
						new Uint8Array(memory0.buffer, ptr4, valLenBytes4).set(valData4);
					}
					dataView(_jcoDataViewCacheContext, memory0).setUint32((arg2 >>> 0) + 8, len4, !0);
					dataView(_jcoDataViewCacheContext, memory0).setUint32((arg2 >>> 0) + 4, ptr4, !0);
					break;
				}
				case "err": {
					let e = variant7.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 1, !0);
					var variant6 = e;
					switch (variant6.tag) {
						case "last-operation-failed": {
							let e = variant6.val;
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 4, 0, !0);
							if (!(e instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error\" resource.");
							var handle5 = e[symbolRscHandle];
							if (!handle5) {
								let rep = (e[symbolRscRep] ?? ++captureCnt1) >>> 0;
								captureTable1.set(rep, e);
								handle5 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
							}
							dataView(_jcoDataViewCacheContext, memory0).setInt32((arg2 >>> 0) + 8, handle5, !0);
							break;
						}
						case "closed":
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 4, 1, !0);
							break;
						default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant6.tag)}\` (received \`${variant6}\`) specified for \`StreamError\``);
					}
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant7,
						valueType: typeof variant7
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]input-stream.read\"][Instruction::Return]", {
				funcName: "[method]input-stream.read",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline28.fnName = "wasi:io/streams@0.2.12#read";
		let _trampoline29 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable3[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable3.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(OutputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.check-write\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "checkWrite",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.checkWrite())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 8, toUint64(_jcoStrictNumericContext, e), !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var variant5 = e;
					switch (variant5.tag) {
						case "last-operation-failed": {
							let e = variant5.val;
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 8, 0, !0);
							if (!(e instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error\" resource.");
							var handle4 = e[symbolRscHandle];
							if (!handle4) {
								let rep = (e[symbolRscRep] ?? ++captureCnt1) >>> 0;
								captureTable1.set(rep, e);
								handle4 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
							}
							dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 12, handle4, !0);
							break;
						}
						case "closed":
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 8, 1, !0);
							break;
						default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant5.tag)}\` (received \`${variant5}\`) specified for \`StreamError\``);
					}
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.check-write\"][Instruction::Return]", {
				funcName: "[method]output-stream.check-write",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline29.fnName = "wasi:io/streams@0.2.12#checkWrite";
		let _trampoline30 = function(arg0, arg1, arg2, arg3) {
			var handle1 = arg0;
			var rep2 = handleTable3[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable3.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(OutputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			var ptr3 = arg1 >>> 0 >>> 0;
			var len3 = arg2;
			if (ptr3 < 0 || len3 < 0 || len3 > 268435455 || ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
			if (ptr3 % 1 != 0) throw TypeError(`list pointer [${ptr3}] is not aligned to 1`);
			var result3 = new Uint8Array(memory0.buffer.slice(ptr3, ptr3 + len3 * 1));
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.write\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "write",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet4 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.write(result3))
				});
				ret = typeof hostRet4 == "object" && hostRet4 && (hostRet4.tag === "ok" || hostRet4.tag === "err") ? hostRet4 : {
					tag: "ok",
					val: hostRet4
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant7 = ret;
			switch (variant7.tag) {
				case "ok":
					variant7.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg3 >>> 0) + 0, 0, !0);
					break;
				case "err": {
					let e = variant7.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg3 >>> 0) + 0, 1, !0);
					var variant6 = e;
					switch (variant6.tag) {
						case "last-operation-failed": {
							let e = variant6.val;
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg3 >>> 0) + 4, 0, !0);
							if (!(e instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error\" resource.");
							var handle5 = e[symbolRscHandle];
							if (!handle5) {
								let rep = (e[symbolRscRep] ?? ++captureCnt1) >>> 0;
								captureTable1.set(rep, e);
								handle5 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
							}
							dataView(_jcoDataViewCacheContext, memory0).setInt32((arg3 >>> 0) + 8, handle5, !0);
							break;
						}
						case "closed":
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg3 >>> 0) + 4, 1, !0);
							break;
						default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant6.tag)}\` (received \`${variant6}\`) specified for \`StreamError\``);
					}
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant7,
						valueType: typeof variant7
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.write\"][Instruction::Return]", {
				funcName: "[method]output-stream.write",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline30.fnName = "wasi:io/streams@0.2.12#write";
		let _trampoline31 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable3[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable3.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(OutputStream.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.blocking-flush\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "blockingFlush",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.blockingFlush())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok":
					variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					break;
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var variant5 = e;
					switch (variant5.tag) {
						case "last-operation-failed": {
							let e = variant5.val;
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 4, 0, !0);
							if (!(e instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error\" resource.");
							var handle4 = e[symbolRscHandle];
							if (!handle4) {
								let rep = (e[symbolRscRep] ?? ++captureCnt1) >>> 0;
								captureTable1.set(rep, e);
								handle4 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
							}
							dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 8, handle4, !0);
							break;
						}
						case "closed":
							dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 4, 1, !0);
							break;
						default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant5.tag)}\` (received \`${variant5}\`) specified for \`StreamError\``);
					}
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:io/streams@0.2.12\", function=\"[method]output-stream.blocking-flush\"][Instruction::Return]", {
				funcName: "[method]output-stream.blocking-flush",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline31.fnName = "wasi:io/streams@0.2.12#blockingFlush";
		let handleTable6 = [T_FLAG, 0];
		handleTable6._createdReps = new Set();
		handleTable6._componentIdx = 0;
		let captureTable6 = new Map();
		let captureCnt6 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable6,
			captures: captureTable6
		});
		HANDLE_TABLES[6] = handleTable6;
		let _trampoline32 = function(arg0, arg1, arg2) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.read-via-stream\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "readViaStream",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.readViaStream(BigInt.asUintN(64, BigInt(arg1))))
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 0, !0);
					if (!(e instanceof InputStream)) throw TypeError("Resource error: Not a valid \"InputStream\" resource.");
					var handle4 = e[symbolRscHandle];
					if (!handle4) {
						let rep = (e[symbolRscRep] ?? ++captureCnt2) >>> 0;
						captureTable2.set(rep, e);
						handle4 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable2, rep);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt32((arg2 >>> 0) + 4, handle4, !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 1, !0);
					var val5 = e;
					let enum5;
					switch (val5) {
						case "access":
							enum5 = 0;
							break;
						case "would-block":
							enum5 = 1;
							break;
						case "already":
							enum5 = 2;
							break;
						case "bad-descriptor":
							enum5 = 3;
							break;
						case "busy":
							enum5 = 4;
							break;
						case "deadlock":
							enum5 = 5;
							break;
						case "quota":
							enum5 = 6;
							break;
						case "exist":
							enum5 = 7;
							break;
						case "file-too-large":
							enum5 = 8;
							break;
						case "illegal-byte-sequence":
							enum5 = 9;
							break;
						case "in-progress":
							enum5 = 10;
							break;
						case "interrupted":
							enum5 = 11;
							break;
						case "invalid":
							enum5 = 12;
							break;
						case "io":
							enum5 = 13;
							break;
						case "is-directory":
							enum5 = 14;
							break;
						case "loop":
							enum5 = 15;
							break;
						case "too-many-links":
							enum5 = 16;
							break;
						case "message-size":
							enum5 = 17;
							break;
						case "name-too-long":
							enum5 = 18;
							break;
						case "no-device":
							enum5 = 19;
							break;
						case "no-entry":
							enum5 = 20;
							break;
						case "no-lock":
							enum5 = 21;
							break;
						case "insufficient-memory":
							enum5 = 22;
							break;
						case "insufficient-space":
							enum5 = 23;
							break;
						case "not-directory":
							enum5 = 24;
							break;
						case "not-empty":
							enum5 = 25;
							break;
						case "not-recoverable":
							enum5 = 26;
							break;
						case "unsupported":
							enum5 = 27;
							break;
						case "no-tty":
							enum5 = 28;
							break;
						case "no-such-device":
							enum5 = 29;
							break;
						case "overflow":
							enum5 = 30;
							break;
						case "not-permitted":
							enum5 = 31;
							break;
						case "pipe":
							enum5 = 32;
							break;
						case "read-only":
							enum5 = 33;
							break;
						case "invalid-seek":
							enum5 = 34;
							break;
						case "text-file-busy":
							enum5 = 35;
							break;
						case "cross-device":
							enum5 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val5}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 4, enum5, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.read-via-stream\"][Instruction::Return]", {
				funcName: "[method]descriptor.read-via-stream",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline32.fnName = "wasi:filesystem/types@0.2.12#readViaStream";
		let _trampoline33 = function(arg0, arg1, arg2) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.write-via-stream\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "writeViaStream",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.writeViaStream(BigInt.asUintN(64, BigInt(arg1))))
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 0, !0);
					if (!(e instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
					var handle4 = e[symbolRscHandle];
					if (!handle4) {
						let rep = (e[symbolRscRep] ?? ++captureCnt3) >>> 0;
						captureTable3.set(rep, e);
						handle4 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt32((arg2 >>> 0) + 4, handle4, !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 0, 1, !0);
					var val5 = e;
					let enum5;
					switch (val5) {
						case "access":
							enum5 = 0;
							break;
						case "would-block":
							enum5 = 1;
							break;
						case "already":
							enum5 = 2;
							break;
						case "bad-descriptor":
							enum5 = 3;
							break;
						case "busy":
							enum5 = 4;
							break;
						case "deadlock":
							enum5 = 5;
							break;
						case "quota":
							enum5 = 6;
							break;
						case "exist":
							enum5 = 7;
							break;
						case "file-too-large":
							enum5 = 8;
							break;
						case "illegal-byte-sequence":
							enum5 = 9;
							break;
						case "in-progress":
							enum5 = 10;
							break;
						case "interrupted":
							enum5 = 11;
							break;
						case "invalid":
							enum5 = 12;
							break;
						case "io":
							enum5 = 13;
							break;
						case "is-directory":
							enum5 = 14;
							break;
						case "loop":
							enum5 = 15;
							break;
						case "too-many-links":
							enum5 = 16;
							break;
						case "message-size":
							enum5 = 17;
							break;
						case "name-too-long":
							enum5 = 18;
							break;
						case "no-device":
							enum5 = 19;
							break;
						case "no-entry":
							enum5 = 20;
							break;
						case "no-lock":
							enum5 = 21;
							break;
						case "insufficient-memory":
							enum5 = 22;
							break;
						case "insufficient-space":
							enum5 = 23;
							break;
						case "not-directory":
							enum5 = 24;
							break;
						case "not-empty":
							enum5 = 25;
							break;
						case "not-recoverable":
							enum5 = 26;
							break;
						case "unsupported":
							enum5 = 27;
							break;
						case "no-tty":
							enum5 = 28;
							break;
						case "no-such-device":
							enum5 = 29;
							break;
						case "overflow":
							enum5 = 30;
							break;
						case "not-permitted":
							enum5 = 31;
							break;
						case "pipe":
							enum5 = 32;
							break;
						case "read-only":
							enum5 = 33;
							break;
						case "invalid-seek":
							enum5 = 34;
							break;
						case "text-file-busy":
							enum5 = 35;
							break;
						case "cross-device":
							enum5 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val5}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg2 >>> 0) + 4, enum5, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.write-via-stream\"][Instruction::Return]", {
				funcName: "[method]descriptor.write-via-stream",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline33.fnName = "wasi:filesystem/types@0.2.12#writeViaStream";
		let _trampoline34 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.append-via-stream\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "appendViaStream",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.appendViaStream())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					if (!(e instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
					var handle4 = e[symbolRscHandle];
					if (!handle4) {
						let rep = (e[symbolRscRep] ?? ++captureCnt3) >>> 0;
						captureTable3.set(rep, e);
						handle4 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 4, handle4, !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var val5 = e;
					let enum5;
					switch (val5) {
						case "access":
							enum5 = 0;
							break;
						case "would-block":
							enum5 = 1;
							break;
						case "already":
							enum5 = 2;
							break;
						case "bad-descriptor":
							enum5 = 3;
							break;
						case "busy":
							enum5 = 4;
							break;
						case "deadlock":
							enum5 = 5;
							break;
						case "quota":
							enum5 = 6;
							break;
						case "exist":
							enum5 = 7;
							break;
						case "file-too-large":
							enum5 = 8;
							break;
						case "illegal-byte-sequence":
							enum5 = 9;
							break;
						case "in-progress":
							enum5 = 10;
							break;
						case "interrupted":
							enum5 = 11;
							break;
						case "invalid":
							enum5 = 12;
							break;
						case "io":
							enum5 = 13;
							break;
						case "is-directory":
							enum5 = 14;
							break;
						case "loop":
							enum5 = 15;
							break;
						case "too-many-links":
							enum5 = 16;
							break;
						case "message-size":
							enum5 = 17;
							break;
						case "name-too-long":
							enum5 = 18;
							break;
						case "no-device":
							enum5 = 19;
							break;
						case "no-entry":
							enum5 = 20;
							break;
						case "no-lock":
							enum5 = 21;
							break;
						case "insufficient-memory":
							enum5 = 22;
							break;
						case "insufficient-space":
							enum5 = 23;
							break;
						case "not-directory":
							enum5 = 24;
							break;
						case "not-empty":
							enum5 = 25;
							break;
						case "not-recoverable":
							enum5 = 26;
							break;
						case "unsupported":
							enum5 = 27;
							break;
						case "no-tty":
							enum5 = 28;
							break;
						case "no-such-device":
							enum5 = 29;
							break;
						case "overflow":
							enum5 = 30;
							break;
						case "not-permitted":
							enum5 = 31;
							break;
						case "pipe":
							enum5 = 32;
							break;
						case "read-only":
							enum5 = 33;
							break;
						case "invalid-seek":
							enum5 = 34;
							break;
						case "text-file-busy":
							enum5 = 35;
							break;
						case "cross-device":
							enum5 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val5}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 4, enum5, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.append-via-stream\"][Instruction::Return]", {
				funcName: "[method]descriptor.append-via-stream",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline34.fnName = "wasi:filesystem/types@0.2.12#appendViaStream";
		let _trampoline35 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.get-flags\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getFlags",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.getFlags())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					let flags4 = 0;
					if (typeof e == "object" && e) flags4 = !!e.read | 0 | !!e.write << 1 | !!e.fileIntegritySync << 2 | !!e.dataIntegritySync << 3 | !!e.requestedWriteSync << 4 | !!e.mutateDirectory << 5;
					else if (e != null) throw TypeError("only an object, undefined or null can be converted to flags");
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 1, flags4, !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var val5 = e;
					let enum5;
					switch (val5) {
						case "access":
							enum5 = 0;
							break;
						case "would-block":
							enum5 = 1;
							break;
						case "already":
							enum5 = 2;
							break;
						case "bad-descriptor":
							enum5 = 3;
							break;
						case "busy":
							enum5 = 4;
							break;
						case "deadlock":
							enum5 = 5;
							break;
						case "quota":
							enum5 = 6;
							break;
						case "exist":
							enum5 = 7;
							break;
						case "file-too-large":
							enum5 = 8;
							break;
						case "illegal-byte-sequence":
							enum5 = 9;
							break;
						case "in-progress":
							enum5 = 10;
							break;
						case "interrupted":
							enum5 = 11;
							break;
						case "invalid":
							enum5 = 12;
							break;
						case "io":
							enum5 = 13;
							break;
						case "is-directory":
							enum5 = 14;
							break;
						case "loop":
							enum5 = 15;
							break;
						case "too-many-links":
							enum5 = 16;
							break;
						case "message-size":
							enum5 = 17;
							break;
						case "name-too-long":
							enum5 = 18;
							break;
						case "no-device":
							enum5 = 19;
							break;
						case "no-entry":
							enum5 = 20;
							break;
						case "no-lock":
							enum5 = 21;
							break;
						case "insufficient-memory":
							enum5 = 22;
							break;
						case "insufficient-space":
							enum5 = 23;
							break;
						case "not-directory":
							enum5 = 24;
							break;
						case "not-empty":
							enum5 = 25;
							break;
						case "not-recoverable":
							enum5 = 26;
							break;
						case "unsupported":
							enum5 = 27;
							break;
						case "no-tty":
							enum5 = 28;
							break;
						case "no-such-device":
							enum5 = 29;
							break;
						case "overflow":
							enum5 = 30;
							break;
						case "not-permitted":
							enum5 = 31;
							break;
						case "pipe":
							enum5 = 32;
							break;
						case "read-only":
							enum5 = 33;
							break;
						case "invalid-seek":
							enum5 = 34;
							break;
						case "text-file-busy":
							enum5 = 35;
							break;
						case "cross-device":
							enum5 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val5}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 1, enum5, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.get-flags\"][Instruction::Return]", {
				funcName: "[method]descriptor.get-flags",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline35.fnName = "wasi:filesystem/types@0.2.12#getFlags";
		let _trampoline36 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.stat\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "stat",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.stat())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant13 = ret;
			switch (variant13.tag) {
				case "ok": {
					let e = variant13.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					var { type: v4_0, linkCount: v4_1, size: v4_2, dataAccessTimestamp: v4_3, dataModificationTimestamp: v4_4, statusChangeTimestamp: v4_5 } = e;
					var val5 = v4_0;
					let enum5;
					switch (val5) {
						case "unknown":
							enum5 = 0;
							break;
						case "block-device":
							enum5 = 1;
							break;
						case "character-device":
							enum5 = 2;
							break;
						case "directory":
							enum5 = 3;
							break;
						case "fifo":
							enum5 = 4;
							break;
						case "symbolic-link":
							enum5 = 5;
							break;
						case "regular-file":
							enum5 = 6;
							break;
						case "socket":
							enum5 = 7;
							break;
						default:
							v4_0 instanceof Error && console.error(v4_0);
							throw TypeError(`"${val5}" is not one of the cases of descriptor-type`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 8, enum5, !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 16, toUint64(_jcoStrictNumericContext, v4_1), !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 24, toUint64(_jcoStrictNumericContext, v4_2), !0);
					var variant7 = v4_3;
					if (variant7 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 32, 0, !0);
					else {
						let e = variant7;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 32, 1, !0);
						var { seconds: v6_0, nanoseconds: v6_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 40, toUint64(_jcoStrictNumericContext, v6_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 48, toUint32(_jcoStrictNumericContext, v6_1), !0);
					}
					var variant9 = v4_4;
					if (variant9 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 56, 0, !0);
					else {
						let e = variant9;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 56, 1, !0);
						var { seconds: v8_0, nanoseconds: v8_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 64, toUint64(_jcoStrictNumericContext, v8_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 72, toUint32(_jcoStrictNumericContext, v8_1), !0);
					}
					var variant11 = v4_5;
					if (variant11 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 80, 0, !0);
					else {
						let e = variant11;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 80, 1, !0);
						var { seconds: v10_0, nanoseconds: v10_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 88, toUint64(_jcoStrictNumericContext, v10_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg1 >>> 0) + 96, toUint32(_jcoStrictNumericContext, v10_1), !0);
					}
					break;
				}
				case "err": {
					let e = variant13.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var val12 = e;
					let enum12;
					switch (val12) {
						case "access":
							enum12 = 0;
							break;
						case "would-block":
							enum12 = 1;
							break;
						case "already":
							enum12 = 2;
							break;
						case "bad-descriptor":
							enum12 = 3;
							break;
						case "busy":
							enum12 = 4;
							break;
						case "deadlock":
							enum12 = 5;
							break;
						case "quota":
							enum12 = 6;
							break;
						case "exist":
							enum12 = 7;
							break;
						case "file-too-large":
							enum12 = 8;
							break;
						case "illegal-byte-sequence":
							enum12 = 9;
							break;
						case "in-progress":
							enum12 = 10;
							break;
						case "interrupted":
							enum12 = 11;
							break;
						case "invalid":
							enum12 = 12;
							break;
						case "io":
							enum12 = 13;
							break;
						case "is-directory":
							enum12 = 14;
							break;
						case "loop":
							enum12 = 15;
							break;
						case "too-many-links":
							enum12 = 16;
							break;
						case "message-size":
							enum12 = 17;
							break;
						case "name-too-long":
							enum12 = 18;
							break;
						case "no-device":
							enum12 = 19;
							break;
						case "no-entry":
							enum12 = 20;
							break;
						case "no-lock":
							enum12 = 21;
							break;
						case "insufficient-memory":
							enum12 = 22;
							break;
						case "insufficient-space":
							enum12 = 23;
							break;
						case "not-directory":
							enum12 = 24;
							break;
						case "not-empty":
							enum12 = 25;
							break;
						case "not-recoverable":
							enum12 = 26;
							break;
						case "unsupported":
							enum12 = 27;
							break;
						case "no-tty":
							enum12 = 28;
							break;
						case "no-such-device":
							enum12 = 29;
							break;
						case "overflow":
							enum12 = 30;
							break;
						case "not-permitted":
							enum12 = 31;
							break;
						case "pipe":
							enum12 = 32;
							break;
						case "read-only":
							enum12 = 33;
							break;
						case "invalid-seek":
							enum12 = 34;
							break;
						case "text-file-busy":
							enum12 = 35;
							break;
						case "cross-device":
							enum12 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val12}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 8, enum12, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant13,
						valueType: typeof variant13
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.stat\"][Instruction::Return]", {
				funcName: "[method]descriptor.stat",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline36.fnName = "wasi:filesystem/types@0.2.12#stat";
		let _trampoline37 = function(arg0, arg1, arg2, arg3, arg4) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			if (arg1 & 4294967294) throw TypeError("flags have extraneous bits set");
			var flags3 = { symlinkFollow: !!(arg1 & 1) };
			var ptr4 = arg2 >>> 0 >>> 0;
			var len4 = arg3 >>> 0;
			if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.stat-at\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "statAt",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet5 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.statAt(flags3, result4))
				});
				ret = typeof hostRet5 == "object" && hostRet5 && (hostRet5.tag === "ok" || hostRet5.tag === "err") ? hostRet5 : {
					tag: "ok",
					val: hostRet5
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant15 = ret;
			switch (variant15.tag) {
				case "ok": {
					let e = variant15.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 0, 0, !0);
					var { type: v6_0, linkCount: v6_1, size: v6_2, dataAccessTimestamp: v6_3, dataModificationTimestamp: v6_4, statusChangeTimestamp: v6_5 } = e;
					var val7 = v6_0;
					let enum7;
					switch (val7) {
						case "unknown":
							enum7 = 0;
							break;
						case "block-device":
							enum7 = 1;
							break;
						case "character-device":
							enum7 = 2;
							break;
						case "directory":
							enum7 = 3;
							break;
						case "fifo":
							enum7 = 4;
							break;
						case "symbolic-link":
							enum7 = 5;
							break;
						case "regular-file":
							enum7 = 6;
							break;
						case "socket":
							enum7 = 7;
							break;
						default:
							v6_0 instanceof Error && console.error(v6_0);
							throw TypeError(`"${val7}" is not one of the cases of descriptor-type`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 8, enum7, !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 16, toUint64(_jcoStrictNumericContext, v6_1), !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 24, toUint64(_jcoStrictNumericContext, v6_2), !0);
					var variant9 = v6_3;
					if (variant9 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 32, 0, !0);
					else {
						let e = variant9;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 32, 1, !0);
						var { seconds: v8_0, nanoseconds: v8_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 40, toUint64(_jcoStrictNumericContext, v8_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg4 >>> 0) + 48, toUint32(_jcoStrictNumericContext, v8_1), !0);
					}
					var variant11 = v6_4;
					if (variant11 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 56, 0, !0);
					else {
						let e = variant11;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 56, 1, !0);
						var { seconds: v10_0, nanoseconds: v10_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 64, toUint64(_jcoStrictNumericContext, v10_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg4 >>> 0) + 72, toUint32(_jcoStrictNumericContext, v10_1), !0);
					}
					var variant13 = v6_5;
					if (variant13 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 80, 0, !0);
					else {
						let e = variant13;
						dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 80, 1, !0);
						var { seconds: v12_0, nanoseconds: v12_1 } = e;
						dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 88, toUint64(_jcoStrictNumericContext, v12_0), !0);
						dataView(_jcoDataViewCacheContext, memory0).setInt32((arg4 >>> 0) + 96, toUint32(_jcoStrictNumericContext, v12_1), !0);
					}
					break;
				}
				case "err": {
					let e = variant15.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 0, 1, !0);
					var val14 = e;
					let enum14;
					switch (val14) {
						case "access":
							enum14 = 0;
							break;
						case "would-block":
							enum14 = 1;
							break;
						case "already":
							enum14 = 2;
							break;
						case "bad-descriptor":
							enum14 = 3;
							break;
						case "busy":
							enum14 = 4;
							break;
						case "deadlock":
							enum14 = 5;
							break;
						case "quota":
							enum14 = 6;
							break;
						case "exist":
							enum14 = 7;
							break;
						case "file-too-large":
							enum14 = 8;
							break;
						case "illegal-byte-sequence":
							enum14 = 9;
							break;
						case "in-progress":
							enum14 = 10;
							break;
						case "interrupted":
							enum14 = 11;
							break;
						case "invalid":
							enum14 = 12;
							break;
						case "io":
							enum14 = 13;
							break;
						case "is-directory":
							enum14 = 14;
							break;
						case "loop":
							enum14 = 15;
							break;
						case "too-many-links":
							enum14 = 16;
							break;
						case "message-size":
							enum14 = 17;
							break;
						case "name-too-long":
							enum14 = 18;
							break;
						case "no-device":
							enum14 = 19;
							break;
						case "no-entry":
							enum14 = 20;
							break;
						case "no-lock":
							enum14 = 21;
							break;
						case "insufficient-memory":
							enum14 = 22;
							break;
						case "insufficient-space":
							enum14 = 23;
							break;
						case "not-directory":
							enum14 = 24;
							break;
						case "not-empty":
							enum14 = 25;
							break;
						case "not-recoverable":
							enum14 = 26;
							break;
						case "unsupported":
							enum14 = 27;
							break;
						case "no-tty":
							enum14 = 28;
							break;
						case "no-such-device":
							enum14 = 29;
							break;
						case "overflow":
							enum14 = 30;
							break;
						case "not-permitted":
							enum14 = 31;
							break;
						case "pipe":
							enum14 = 32;
							break;
						case "read-only":
							enum14 = 33;
							break;
						case "invalid-seek":
							enum14 = 34;
							break;
						case "text-file-busy":
							enum14 = 35;
							break;
						case "cross-device":
							enum14 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val14}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 8, enum14, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant15,
						valueType: typeof variant15
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.stat-at\"][Instruction::Return]", {
				funcName: "[method]descriptor.stat-at",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline37.fnName = "wasi:filesystem/types@0.2.12#statAt";
		let _trampoline38 = function(arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			if (arg1 & 4294967294) throw TypeError("flags have extraneous bits set");
			var flags3 = { symlinkFollow: !!(arg1 & 1) };
			var ptr4 = arg2 >>> 0 >>> 0;
			var len4 = arg3 >>> 0;
			if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
			if (arg4 & 4294967280) throw TypeError("flags have extraneous bits set");
			var flags5 = {
				create: !!(arg4 & 1),
				directory: !!(arg4 & 2),
				exclusive: !!(arg4 & 4),
				truncate: !!(arg4 & 8)
			};
			if (arg5 & 4294967232) throw TypeError("flags have extraneous bits set");
			var flags6 = {
				read: !!(arg5 & 1),
				write: !!(arg5 & 2),
				fileIntegritySync: !!(arg5 & 4),
				dataIntegritySync: !!(arg5 & 8),
				requestedWriteSync: !!(arg5 & 16),
				mutateDirectory: !!(arg5 & 32)
			};
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.open-at\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "openAt",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet7 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.openAt(flags3, result4, flags5, flags6))
				});
				ret = typeof hostRet7 == "object" && hostRet7 && (hostRet7.tag === "ok" || hostRet7.tag === "err") ? hostRet7 : {
					tag: "ok",
					val: hostRet7
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant10 = ret;
			switch (variant10.tag) {
				case "ok": {
					let e = variant10.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg6 >>> 0) + 0, 0, !0);
					if (!(e instanceof Descriptor)) throw TypeError("Resource error: Not a valid \"Descriptor\" resource.");
					var handle8 = e[symbolRscHandle];
					if (!handle8) {
						let rep = (e[symbolRscRep] ?? ++captureCnt6) >>> 0;
						captureTable6.set(rep, e);
						handle8 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable6, rep);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt32((arg6 >>> 0) + 4, handle8, !0);
					break;
				}
				case "err": {
					let e = variant10.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg6 >>> 0) + 0, 1, !0);
					var val9 = e;
					let enum9;
					switch (val9) {
						case "access":
							enum9 = 0;
							break;
						case "would-block":
							enum9 = 1;
							break;
						case "already":
							enum9 = 2;
							break;
						case "bad-descriptor":
							enum9 = 3;
							break;
						case "busy":
							enum9 = 4;
							break;
						case "deadlock":
							enum9 = 5;
							break;
						case "quota":
							enum9 = 6;
							break;
						case "exist":
							enum9 = 7;
							break;
						case "file-too-large":
							enum9 = 8;
							break;
						case "illegal-byte-sequence":
							enum9 = 9;
							break;
						case "in-progress":
							enum9 = 10;
							break;
						case "interrupted":
							enum9 = 11;
							break;
						case "invalid":
							enum9 = 12;
							break;
						case "io":
							enum9 = 13;
							break;
						case "is-directory":
							enum9 = 14;
							break;
						case "loop":
							enum9 = 15;
							break;
						case "too-many-links":
							enum9 = 16;
							break;
						case "message-size":
							enum9 = 17;
							break;
						case "name-too-long":
							enum9 = 18;
							break;
						case "no-device":
							enum9 = 19;
							break;
						case "no-entry":
							enum9 = 20;
							break;
						case "no-lock":
							enum9 = 21;
							break;
						case "insufficient-memory":
							enum9 = 22;
							break;
						case "insufficient-space":
							enum9 = 23;
							break;
						case "not-directory":
							enum9 = 24;
							break;
						case "not-empty":
							enum9 = 25;
							break;
						case "not-recoverable":
							enum9 = 26;
							break;
						case "unsupported":
							enum9 = 27;
							break;
						case "no-tty":
							enum9 = 28;
							break;
						case "no-such-device":
							enum9 = 29;
							break;
						case "overflow":
							enum9 = 30;
							break;
						case "not-permitted":
							enum9 = 31;
							break;
						case "pipe":
							enum9 = 32;
							break;
						case "read-only":
							enum9 = 33;
							break;
						case "invalid-seek":
							enum9 = 34;
							break;
						case "text-file-busy":
							enum9 = 35;
							break;
						case "cross-device":
							enum9 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val9}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg6 >>> 0) + 4, enum9, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant10,
						valueType: typeof variant10
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.open-at\"][Instruction::Return]", {
				funcName: "[method]descriptor.open-at",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline38.fnName = "wasi:filesystem/types@0.2.12#openAt";
		let _trampoline39 = function(arg0, arg1) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.metadata-hash\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "metadataHash",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet3 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.metadataHash())
				});
				ret = typeof hostRet3 == "object" && hostRet3 && (hostRet3.tag === "ok" || hostRet3.tag === "err") ? hostRet3 : {
					tag: "ok",
					val: hostRet3
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant6 = ret;
			switch (variant6.tag) {
				case "ok": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 0, !0);
					var { lower: v4_0, upper: v4_1 } = e;
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 8, toUint64(_jcoStrictNumericContext, v4_0), !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg1 >>> 0) + 16, toUint64(_jcoStrictNumericContext, v4_1), !0);
					break;
				}
				case "err": {
					let e = variant6.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 0, 1, !0);
					var val5 = e;
					let enum5;
					switch (val5) {
						case "access":
							enum5 = 0;
							break;
						case "would-block":
							enum5 = 1;
							break;
						case "already":
							enum5 = 2;
							break;
						case "bad-descriptor":
							enum5 = 3;
							break;
						case "busy":
							enum5 = 4;
							break;
						case "deadlock":
							enum5 = 5;
							break;
						case "quota":
							enum5 = 6;
							break;
						case "exist":
							enum5 = 7;
							break;
						case "file-too-large":
							enum5 = 8;
							break;
						case "illegal-byte-sequence":
							enum5 = 9;
							break;
						case "in-progress":
							enum5 = 10;
							break;
						case "interrupted":
							enum5 = 11;
							break;
						case "invalid":
							enum5 = 12;
							break;
						case "io":
							enum5 = 13;
							break;
						case "is-directory":
							enum5 = 14;
							break;
						case "loop":
							enum5 = 15;
							break;
						case "too-many-links":
							enum5 = 16;
							break;
						case "message-size":
							enum5 = 17;
							break;
						case "name-too-long":
							enum5 = 18;
							break;
						case "no-device":
							enum5 = 19;
							break;
						case "no-entry":
							enum5 = 20;
							break;
						case "no-lock":
							enum5 = 21;
							break;
						case "insufficient-memory":
							enum5 = 22;
							break;
						case "insufficient-space":
							enum5 = 23;
							break;
						case "not-directory":
							enum5 = 24;
							break;
						case "not-empty":
							enum5 = 25;
							break;
						case "not-recoverable":
							enum5 = 26;
							break;
						case "unsupported":
							enum5 = 27;
							break;
						case "no-tty":
							enum5 = 28;
							break;
						case "no-such-device":
							enum5 = 29;
							break;
						case "overflow":
							enum5 = 30;
							break;
						case "not-permitted":
							enum5 = 31;
							break;
						case "pipe":
							enum5 = 32;
							break;
						case "read-only":
							enum5 = 33;
							break;
						case "invalid-seek":
							enum5 = 34;
							break;
						case "text-file-busy":
							enum5 = 35;
							break;
						case "cross-device":
							enum5 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val5}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg1 >>> 0) + 8, enum5, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant6,
						valueType: typeof variant6
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.metadata-hash\"][Instruction::Return]", {
				funcName: "[method]descriptor.metadata-hash",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline39.fnName = "wasi:filesystem/types@0.2.12#metadataHash";
		let _trampoline40 = function(arg0, arg1, arg2, arg3, arg4) {
			var handle1 = arg0;
			var rep2 = handleTable6[(handle1 << 1) + 1] % T_OWN;
			var rsc0 = captureTable6.get(rep2);
			if (!rsc0) {
				rsc0 = Object.create(Descriptor.prototype);
				Object.defineProperty(rsc0, symbolRscHandle, {
					writable: !0,
					value: handle1
				});
				Object.defineProperty(rsc0, symbolRscRep, {
					writable: !0,
					value: rep2
				});
			}
			_jcoCurrentBorrowContext.borrows.push(rsc0);
			if (arg1 & 4294967294) throw TypeError("flags have extraneous bits set");
			var flags3 = { symlinkFollow: !!(arg1 & 1) };
			var ptr4 = arg2 >>> 0 >>> 0;
			var len4 = arg3 >>> 0;
			if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
			var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.metadata-hash-at\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "metadataHashAt",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "result-catch-handler",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				let hostRet5 = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => rsc0.metadataHashAt(flags3, result4))
				});
				ret = typeof hostRet5 == "object" && hostRet5 && (hostRet5.tag === "ok" || hostRet5.tag === "err") ? hostRet5 : {
					tag: "ok",
					val: hostRet5
				};
			} catch (e) {
				if (getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(e)) throw e;
				ret = {
					tag: "err",
					val: getErrorPayload(hasOwnProperty, e)
				};
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			for (let entry of _jcoCurrentBorrowContext.borrows) {
				let rsc = entry.rsc ?? entry;
				entry.drop && rsc[symbolRscHandle] && entry.drop(rsc[symbolRscHandle]);
				rsc[symbolRscHandle] = void 0;
			}
			_jcoCurrentBorrowContext.borrows = [];
			var variant8 = ret;
			switch (variant8.tag) {
				case "ok": {
					let e = variant8.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 0, 0, !0);
					var { lower: v6_0, upper: v6_1 } = e;
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 8, toUint64(_jcoStrictNumericContext, v6_0), !0);
					dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg4 >>> 0) + 16, toUint64(_jcoStrictNumericContext, v6_1), !0);
					break;
				}
				case "err": {
					let e = variant8.val;
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 0, 1, !0);
					var val7 = e;
					let enum7;
					switch (val7) {
						case "access":
							enum7 = 0;
							break;
						case "would-block":
							enum7 = 1;
							break;
						case "already":
							enum7 = 2;
							break;
						case "bad-descriptor":
							enum7 = 3;
							break;
						case "busy":
							enum7 = 4;
							break;
						case "deadlock":
							enum7 = 5;
							break;
						case "quota":
							enum7 = 6;
							break;
						case "exist":
							enum7 = 7;
							break;
						case "file-too-large":
							enum7 = 8;
							break;
						case "illegal-byte-sequence":
							enum7 = 9;
							break;
						case "in-progress":
							enum7 = 10;
							break;
						case "interrupted":
							enum7 = 11;
							break;
						case "invalid":
							enum7 = 12;
							break;
						case "io":
							enum7 = 13;
							break;
						case "is-directory":
							enum7 = 14;
							break;
						case "loop":
							enum7 = 15;
							break;
						case "too-many-links":
							enum7 = 16;
							break;
						case "message-size":
							enum7 = 17;
							break;
						case "name-too-long":
							enum7 = 18;
							break;
						case "no-device":
							enum7 = 19;
							break;
						case "no-entry":
							enum7 = 20;
							break;
						case "no-lock":
							enum7 = 21;
							break;
						case "insufficient-memory":
							enum7 = 22;
							break;
						case "insufficient-space":
							enum7 = 23;
							break;
						case "not-directory":
							enum7 = 24;
							break;
						case "not-empty":
							enum7 = 25;
							break;
						case "not-recoverable":
							enum7 = 26;
							break;
						case "unsupported":
							enum7 = 27;
							break;
						case "no-tty":
							enum7 = 28;
							break;
						case "no-such-device":
							enum7 = 29;
							break;
						case "overflow":
							enum7 = 30;
							break;
						case "not-permitted":
							enum7 = 31;
							break;
						case "pipe":
							enum7 = 32;
							break;
						case "read-only":
							enum7 = 33;
							break;
						case "invalid-seek":
							enum7 = 34;
							break;
						case "text-file-busy":
							enum7 = 35;
							break;
						case "cross-device":
							enum7 = 36;
							break;
						default:
							e instanceof Error && console.error(e);
							throw TypeError(`"${val7}" is not one of the cases of error-code`);
					}
					dataView(_jcoDataViewCacheContext, memory0).setInt8((arg4 >>> 0) + 8, enum7, !0);
					break;
				}
				default:
					_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
						value: variant8,
						valueType: typeof variant8
					});
					throw TypeError("invalid variant specified for result");
			}
			_debugLog("[iface=\"wasi:filesystem/types@0.2.12\", function=\"[method]descriptor.metadata-hash-at\"][Instruction::Return]", {
				funcName: "[method]descriptor.metadata-hash-at",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline40.fnName = "wasi:filesystem/types@0.2.12#metadataHashAt";
		let _trampoline41 = function(arg0) {
			_debugLog("[iface=\"wasi:cli/environment@0.2.12\", function=\"get-environment\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getEnvironment",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getEnvironment())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var vec3 = ret;
			var len3 = vec3.length;
			var result3 = ((...args) => {
				let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
				let previousMayLeave = state.mayLeave;
				let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
				let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
				let previousStorage = thread?.storage;
				thread && (thread.storage = [0, 0]);
				state.mayLeave = !1;
				let restore = () => {
					state.mayLeave = previousMayLeave;
					thread && (thread.storage = previousStorage);
				};
				let result;
				try {
					result = realloc0(...args);
				} catch (err) {
					restore();
					throw err;
				}
				if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
				restore();
				return result;
			})(0, 0, 4, len3 * 16);
			result3 >>>= 0;
			if (result3 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
			if (result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
			if (result3 < 0 || len3 < 0 || len3 > 16777215 || result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
			for (let i = 0; i < vec3.length; i++) {
				let e = vec3[i];
				let base = result3 + i * 16;
				var [tuple0_0, tuple0_1] = e;
				var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, tuple0_0, ((...args) => {
					let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
					let previousMayLeave = state.mayLeave;
					let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
					let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
					let previousStorage = thread?.storage;
					thread && (thread.storage = [0, 0]);
					state.mayLeave = !1;
					let restore = () => {
						state.mayLeave = previousMayLeave;
						thread && (thread.storage = previousStorage);
					};
					let result;
					try {
						result = realloc0(...args);
					} catch (err) {
						restore();
						throw err;
					}
					if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
					restore();
					return result;
				}), memory0);
				var ptr1 = encodeRes.ptr;
				var len1 = encodeRes.len;
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len1, !0);
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr1, !0);
				var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, tuple0_1, ((...args) => {
					let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
					let previousMayLeave = state.mayLeave;
					let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
					let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
					let previousStorage = thread?.storage;
					thread && (thread.storage = [0, 0]);
					state.mayLeave = !1;
					let restore = () => {
						state.mayLeave = previousMayLeave;
						thread && (thread.storage = previousStorage);
					};
					let result;
					try {
						result = realloc0(...args);
					} catch (err) {
						restore();
						throw err;
					}
					if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
					restore();
					return result;
				}), memory0);
				var ptr2 = encodeRes.ptr;
				var len2 = encodeRes.len;
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len2, !0);
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr2, !0);
			}
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg0 >>> 0) + 4, len3, !0);
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg0 >>> 0) + 0, result3, !0);
			_debugLog("[iface=\"wasi:cli/environment@0.2.12\", function=\"get-environment\"][Instruction::Return]", {
				funcName: "get-environment",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline41.fnName = "wasi:cli/environment@0.2.12#getEnvironment";
		let handleTable4 = [T_FLAG, 0];
		handleTable4._createdReps = new Set();
		handleTable4._componentIdx = 0;
		let captureTable4 = new Map();
		let captureCnt4 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable4,
			captures: captureTable4
		});
		HANDLE_TABLES[4] = handleTable4;
		let _trampoline42 = function(arg0) {
			_debugLog("[iface=\"wasi:cli/terminal-stdin@0.2.12\", function=\"get-terminal-stdin\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getTerminalStdin",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getTerminalStdin())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var variant1 = ret;
			if (variant1 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 0, !0);
			else {
				let e = variant1;
				dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 1, !0);
				if (!(e instanceof TerminalInput)) throw TypeError("Resource error: Not a valid \"TerminalInput\" resource.");
				var handle0 = e[symbolRscHandle];
				if (!handle0) {
					let rep = (e[symbolRscRep] ?? ++captureCnt4) >>> 0;
					captureTable4.set(rep, e);
					handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable4, rep);
				}
				dataView(_jcoDataViewCacheContext, memory0).setInt32((arg0 >>> 0) + 4, handle0, !0);
			}
			_debugLog("[iface=\"wasi:cli/terminal-stdin@0.2.12\", function=\"get-terminal-stdin\"][Instruction::Return]", {
				funcName: "get-terminal-stdin",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline42.fnName = "wasi:cli/terminal-stdin@0.2.12#getTerminalStdin";
		let handleTable5 = [T_FLAG, 0];
		handleTable5._createdReps = new Set();
		handleTable5._componentIdx = 0;
		let captureTable5 = new Map();
		let captureCnt5 = 0;
		STORE_TRAP.resourceTables.push({
			handles: handleTable5,
			captures: captureTable5
		});
		HANDLE_TABLES[5] = handleTable5;
		let _trampoline43 = function(arg0) {
			_debugLog("[iface=\"wasi:cli/terminal-stdout@0.2.12\", function=\"get-terminal-stdout\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getTerminalStdout",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getTerminalStdout())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var variant1 = ret;
			if (variant1 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 0, !0);
			else {
				let e = variant1;
				dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 1, !0);
				if (!(e instanceof TerminalOutput)) throw TypeError("Resource error: Not a valid \"TerminalOutput\" resource.");
				var handle0 = e[symbolRscHandle];
				if (!handle0) {
					let rep = (e[symbolRscRep] ?? ++captureCnt5) >>> 0;
					captureTable5.set(rep, e);
					handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable5, rep);
				}
				dataView(_jcoDataViewCacheContext, memory0).setInt32((arg0 >>> 0) + 4, handle0, !0);
			}
			_debugLog("[iface=\"wasi:cli/terminal-stdout@0.2.12\", function=\"get-terminal-stdout\"][Instruction::Return]", {
				funcName: "get-terminal-stdout",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline43.fnName = "wasi:cli/terminal-stdout@0.2.12#getTerminalStdout";
		let _trampoline44 = function(arg0) {
			_debugLog("[iface=\"wasi:cli/terminal-stderr@0.2.12\", function=\"get-terminal-stderr\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getTerminalStderr",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getTerminalStderr())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var variant1 = ret;
			if (variant1 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 0, !0);
			else {
				let e = variant1;
				dataView(_jcoDataViewCacheContext, memory0).setInt8((arg0 >>> 0) + 0, 1, !0);
				if (!(e instanceof TerminalOutput)) throw TypeError("Resource error: Not a valid \"TerminalOutput\" resource.");
				var handle0 = e[symbolRscHandle];
				if (!handle0) {
					let rep = (e[symbolRscRep] ?? ++captureCnt5) >>> 0;
					captureTable5.set(rep, e);
					handle0 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable5, rep);
				}
				dataView(_jcoDataViewCacheContext, memory0).setInt32((arg0 >>> 0) + 4, handle0, !0);
			}
			_debugLog("[iface=\"wasi:cli/terminal-stderr@0.2.12\", function=\"get-terminal-stderr\"][Instruction::Return]", {
				funcName: "get-terminal-stderr",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline44.fnName = "wasi:cli/terminal-stderr@0.2.12#getTerminalStderr";
		let _trampoline45 = function(arg0) {
			_debugLog("[iface=\"wasi:clocks/wall-clock@0.2.12\", function=\"now\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "now$1",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => now$1())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var { seconds: v0_0, nanoseconds: v0_1 } = ret;
			dataView(_jcoDataViewCacheContext, memory0).setBigInt64((arg0 >>> 0) + 0, toUint64(_jcoStrictNumericContext, v0_0), !0);
			dataView(_jcoDataViewCacheContext, memory0).setInt32((arg0 >>> 0) + 8, toUint32(_jcoStrictNumericContext, v0_1), !0);
			_debugLog("[iface=\"wasi:clocks/wall-clock@0.2.12\", function=\"now\"][Instruction::Return]", {
				funcName: "now",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline45.fnName = "wasi:clocks/wall-clock@0.2.12#now$1";
		let _trampoline46 = function(arg0) {
			_debugLog("[iface=\"wasi:filesystem/preopens@0.2.12\", function=\"get-directories\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getDirectories",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getDirectories())
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var vec3 = ret;
			var len3 = vec3.length;
			var result3 = ((...args) => {
				let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
				let previousMayLeave = state.mayLeave;
				let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
				let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
				let previousStorage = thread?.storage;
				thread && (thread.storage = [0, 0]);
				state.mayLeave = !1;
				let restore = () => {
					state.mayLeave = previousMayLeave;
					thread && (thread.storage = previousStorage);
				};
				let result;
				try {
					result = realloc0(...args);
				} catch (err) {
					restore();
					throw err;
				}
				if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
				restore();
				return result;
			})(0, 0, 4, len3 * 12);
			result3 >>>= 0;
			if (result3 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
			if (result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 12)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
			if (result3 < 0 || len3 < 0 || len3 > 22369621 || result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 12)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
			for (let i = 0; i < vec3.length; i++) {
				let e = vec3[i];
				let base = result3 + i * 12;
				var [tuple0_0, tuple0_1] = e;
				if (!(tuple0_0 instanceof Descriptor)) throw TypeError("Resource error: Not a valid \"Descriptor\" resource.");
				var handle1 = tuple0_0[symbolRscHandle];
				if (!handle1) {
					let rep = (tuple0_0[symbolRscRep] ?? ++captureCnt6) >>> 0;
					captureTable6.set(rep, tuple0_0);
					handle1 = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable6, rep);
				}
				dataView(_jcoDataViewCacheContext, memory0).setInt32(base + 0, handle1, !0);
				var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, tuple0_1, ((...args) => {
					let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
					let previousMayLeave = state.mayLeave;
					let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
					let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
					let previousStorage = thread?.storage;
					thread && (thread.storage = [0, 0]);
					state.mayLeave = !1;
					let restore = () => {
						state.mayLeave = previousMayLeave;
						thread && (thread.storage = previousStorage);
					};
					let result;
					try {
						result = realloc0(...args);
					} catch (err) {
						restore();
						throw err;
					}
					if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
					restore();
					return result;
				}), memory0);
				var ptr2 = encodeRes.ptr;
				var len2 = encodeRes.len;
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, len2, !0);
				dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, ptr2, !0);
			}
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg0 >>> 0) + 4, len3, !0);
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg0 >>> 0) + 0, result3, !0);
			_debugLog("[iface=\"wasi:filesystem/preopens@0.2.12\", function=\"get-directories\"][Instruction::Return]", {
				funcName: "get-directories",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline46.fnName = "wasi:filesystem/preopens@0.2.12#getDirectories";
		let _trampoline47 = function(arg0, arg1) {
			_debugLog("[iface=\"wasi:random/random@0.2.12\", function=\"get-random-bytes\"] [Instruction::CallInterface] (sync, @ enter)");
			let parentTask;
			let task;
			let threadID;
			let subtask;
			let createTask = () => {
				({task, threadID} = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: -1,
					isAsync: !1,
					entryFnName: "getRandomBytes",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "none",
					callingWasmExport: !1
				}));
			};
			taskCreation: {
				parentTask = getCurrentTask(_jcoTaskLookupContext, 0, _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0)?.taskID)?.task;
				if (!parentTask) {
					createTask();
					break taskCreation;
				}
				createTask();
				subtask = parentTask.getLatestSubtask();
				if (!subtask) throw Error(`Missing subtask (in parent task [${parentTask.id()}]) for host import, has the import been lowered? (ensure asyncImports are set properly)`);
				task.setParentSubtask(subtask);
			}
			task.enterSync();
			let ret;
			try {
				ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: task.componentIdx(),
					taskID: task.id(),
					threadID,
					fn: () => _trackHostOperation(_jcoComponentHostOperationContext, () => getRandomBytes(BigInt.asUintN(64, BigInt(arg0))))
				});
			} catch (err) {
				_debugLog("[Instruction::CallInterface] error during sync call", {
					taskID: task.id(),
					subtaskID: task.getParentSubtask()?.id(),
					err
				});
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
				task.setErrored(err);
				task.reject(err);
				task.exit();
				throw err;
			}
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfInterrupted();
			var val0 = ret;
			var len0 = Array.isArray(val0) ? val0.length : val0.byteLength;
			var ptr0 = ((...args) => {
				let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
				let previousMayLeave = state.mayLeave;
				let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
				let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
				let previousStorage = thread?.storage;
				thread && (thread.storage = [0, 0]);
				state.mayLeave = !1;
				let restore = () => {
					state.mayLeave = previousMayLeave;
					thread && (thread.storage = previousStorage);
				};
				let result;
				try {
					result = realloc0(...args);
				} catch (err) {
					restore();
					throw err;
				}
				if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
				restore();
				return result;
			})(0, 0, 1, len0 * 1);
			ptr0 >>>= 0;
			if (ptr0 % 1 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
			if (ptr0 > memory0.buffer.byteLength || len0 > Math.floor((memory0.buffer.byteLength - ptr0) / 1)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
			let valData0;
			let valLenBytes0 = len0 * 1;
			if (Array.isArray(val0)) {
				let offset = 0;
				let dv0 = new DataView(memory0.buffer);
				for (let v of val0) {
					_requireValidNumericPrimitive.bind(null, "u8")(v);
					dv0.setUint8(ptr0 + offset, v, !0);
					offset += 1;
				}
			} else {
				valData0 = new Uint8Array(val0.buffer || val0, val0.byteOffset, valLenBytes0);
				new Uint8Array(memory0.buffer, ptr0, valLenBytes0).set(valData0);
			}
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg1 >>> 0) + 4, len0, !0);
			dataView(_jcoDataViewCacheContext, memory0).setUint32((arg1 >>> 0) + 0, ptr0, !0);
			_debugLog("[iface=\"wasi:random/random@0.2.12\", function=\"get-random-bytes\"][Instruction::Return]", {
				funcName: "get-random-bytes",
				paramCount: 0,
				async: !1,
				postReturn: !1
			});
			task.resolve([ret]);
			task.exit();
		};
		_trampoline47.fnName = "wasi:random/random@0.2.12#getRandomBytes";
		let exports2;
		let postReturn0;
		let postReturn1;
		let postReturn2;
		let postReturn3;
		let postReturn4;
		let postReturn5;
		let postReturn6;
		let postReturn7;
		let postReturn8;
		let postReturn9;
		let postReturn10;
		let postReturn11;
		let postReturn12;
		let postReturn13;
		let postReturn14;
		let postReturn15;
		let postReturn16;
		let postReturn17;
		let postReturn18;
		let postReturn19;
		let postReturn20;
		let postReturn21;
		let postReturn22;
		let postReturn23;
		let postReturn24;
		let handleTable7 = [T_FLAG, 0];
		handleTable7._createdReps = new Set();
		handleTable7._componentIdx = 0;
		let finalizationRegistry7 = finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable7, handle);
			STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
				componentIdx: 0,
				dtor: exports0[26],
				rep
			});
		});
		HANDLE_TABLES[7] = handleTable7;
		let handleTable8 = [T_FLAG, 0];
		handleTable8._createdReps = new Set();
		handleTable8._componentIdx = 0;
		let finalizationRegistry8 = finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable8, handle);
			STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
				componentIdx: 0,
				dtor: exports0[24],
				rep
			});
		});
		HANDLE_TABLES[8] = handleTable8;
		let handleTable9 = [T_FLAG, 0];
		handleTable9._createdReps = new Set();
		handleTable9._componentIdx = 0;
		let finalizationRegistry9 = finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable9, handle);
			STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
				componentIdx: 0,
				dtor: exports0[25],
				rep
			});
		});
		HANDLE_TABLES[9] = handleTable9;
		let handleTable10 = [T_FLAG, 0];
		handleTable10._createdReps = new Set();
		handleTable10._componentIdx = 0;
		let finalizationRegistry10 = finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable10, handle);
			STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
				componentIdx: 0,
				dtor: exports0[27],
				rep
			});
		});
		HANDLE_TABLES[10] = handleTable10;
		let handleTable11 = [T_FLAG, 0];
		handleTable11._createdReps = new Set();
		handleTable11._componentIdx = 1;
		finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable11, handle);
			STORE_TRAP.stopped || exports0[25](rep);
		});
		HANDLE_TABLES[11] = handleTable11;
		let handleTable12 = [T_FLAG, 0];
		handleTable12._createdReps = new Set();
		handleTable12._componentIdx = 1;
		finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable12, handle);
			STORE_TRAP.stopped || exports0[26](rep);
		});
		HANDLE_TABLES[12] = handleTable12;
		let handleTable13 = [T_FLAG, 0];
		handleTable13._createdReps = new Set();
		handleTable13._componentIdx = 1;
		finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable13, handle);
			STORE_TRAP.stopped || exports0[24](rep);
		});
		HANDLE_TABLES[13] = handleTable13;
		let handleTable14 = [T_FLAG, 0];
		handleTable14._createdReps = new Set();
		handleTable14._componentIdx = 1;
		finalizationRegistryCreate((handle) => {
			let { rep } = rscTableRemove(_jcoResourceRemoveContext, handleTable14, handle);
			STORE_TRAP.stopped || exports0[27](rep);
		});
		HANDLE_TABLES[14] = handleTable14;
		let engine090ConstructorContext;
		class Context {
			constructor(arg0, arg1) {
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
				let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: 0,
					isAsync: !1,
					isManualAsync: !1,
					preserveFutureResult: !1,
					entryFnName: "engine090ConstructorContext",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "throw-result-err",
					callingWasmExport: !0
				});
				task.setCalleeIsAsync(!1);
				task.setFuncTypeIsAsync(!1);
				task.setReturnResultTypeIdx(42);
				task.enterSync();
				CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
				task.setReturnMemoryIdx(0);
				task.setReturnMemory(memory0);
				return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					taskID: task.id(),
					threadID,
					componentIdx: task.componentIdx(),
					fn: () => {
						try {
							var variant2 = arg0;
							let variant2_0;
							let variant2_1;
							let variant2_2;
							let variant2_3;
							if (variant2 == null) {
								variant2_0 = 0;
								variant2_1 = 0;
								variant2_2 = 0;
								variant2_3 = 0;
							} else {
								var variant1 = variant2;
								let variant1_0;
								let variant1_1;
								let variant1_2;
								switch (variant1.tag) {
									case "tinybrowser":
										variant1_0 = 0;
										variant1_1 = 0;
										variant1_2 = 0;
										break;
									case "chrome":
										variant1_0 = 1;
										variant1_1 = 0;
										variant1_2 = 0;
										break;
									case "custom": {
										let e = variant1.val;
										var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
											let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
											let previousMayLeave = state.mayLeave;
											let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
											let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
											let previousStorage = thread?.storage;
											thread && (thread.storage = [0, 0]);
											state.mayLeave = !1;
											let restore = () => {
												state.mayLeave = previousMayLeave;
												thread && (thread.storage = previousStorage);
											};
											let result;
											try {
												result = realloc0(...args);
											} catch (err) {
												restore();
												throw err;
											}
											if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
											restore();
											return result;
										}), memory0);
										var ptr0 = encodeRes.ptr;
										var len0 = encodeRes.len;
										variant1_0 = 2;
										variant1_1 = ptr0;
										variant1_2 = len0;
										break;
									}
									default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant1.tag)}\` (received \`${variant1}\`) specified for \`IdentitySpec\``);
								}
								variant2_0 = 1;
								variant2_1 = variant1_0;
								variant2_2 = variant1_1;
								variant2_3 = variant1_2;
							}
							var variant4 = arg1;
							let variant4_0;
							let variant4_1;
							let variant4_2;
							if (variant4 == null) {
								variant4_0 = 0;
								variant4_1 = 0;
								variant4_2 = 0;
							} else {
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, variant4, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr3 = encodeRes.ptr;
								var len3 = encodeRes.len;
								variant4_0 = 1;
								variant4_1 = ptr3;
								variant4_2 = len3;
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]context\"][Instruction::CallWasm] enter", {
								funcName: "[constructor]context",
								paramCount: 7,
								async: !1,
								postReturn: !0
							});
							let ret;
							try {
								ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
									taskID: task.id(),
									threadID,
									componentIdx: task.componentIdx(),
									fn: () => engine090ConstructorContext(variant2_0, variant2_1, variant2_2, variant2_3, variant4_0, variant4_1, variant4_2)
								});
							} catch (err) {
								_debugLog("[Instruction::CallWasm] error during sync call", {
									taskID: task.id(),
									err
								});
								getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
								task.setErrored(err);
								task.reject(err);
								task.exit();
								throw err;
							}
							task.endFirstSlice();
							let variant8;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
								case 0:
									var handle6 = dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0);
									var rsc5 = new.target === Context ? this : Object.create(Context.prototype);
									Object.defineProperty(rsc5, symbolRscHandle, {
										writable: !0,
										value: handle6
									});
									finalizationRegistry9.register(rsc5, handle6, rsc5);
									Object.defineProperty(rsc5, symbolDispose, {
										writable: !0,
										value: function() {
											finalizationRegistry9.unregister(rsc5);
											let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable9, handle6);
											rsc5[symbolDispose] = emptyFunc;
											rsc5[symbolRscHandle] = void 0;
											STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
												componentIdx: 0,
												dtor: exports0[25],
												rep: handleEntry.rep
											});
										}
									});
									variant8 = {
										tag: "ok",
										val: rsc5
									};
									break;
								case 1:
									var ptr7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
									var len7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
									if (ptr7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - ptr7) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant8 = {
										tag: "err",
										val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr7, len7))
									};
									break;
								default: throw TypeError("invalid variant discriminant for expected");
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]context\"][Instruction::Return]", {
								funcName: "[constructor]context",
								paramCount: 1,
								async: !1,
								postReturn: !0
							});
							let retCopy = variant8;
							task.resolve([retCopy]);
							let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							cstate.mayLeave = !1;
							try {
								postReturn0(ret);
							} catch (err) {
								err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
								task.reject(err);
								throw err;
							}
							cstate.mayLeave = !0;
							task.exit();
							if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
							return retCopy.val;
						} catch (err) {
							if (!task.isResolvedState()) {
								task.setErrored(err);
								task.reject(err);
							}
							task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
							throw err;
						}
					}
				});
			}
		}
		let engine090MethodContextUserAgent;
		Context.prototype.userAgent = function userAgent() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextUserAgent",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(44);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.user-agent\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.user-agent",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextUserAgent(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
						if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
						var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.user-agent\"][Instruction::Return]", {
							funcName: "[method]context.user-agent",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result2]);
						let retCopy = result2;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn1(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextOpenTab;
		Context.prototype.openTab = function openTab(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextOpenTab",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(46);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr3 = encodeRes.ptr;
						var len3 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.open-tab\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.open-tab",
							paramCount: 5,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextOpenTab(handle0, ptr2, len2, ptr3, len3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant7;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var handle5 = dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0);
								var rsc4 = new.target === Tab ? this : Object.create(Tab.prototype);
								Object.defineProperty(rsc4, symbolRscHandle, {
									writable: !0,
									value: handle5
								});
								finalizationRegistry7.register(rsc4, handle5, rsc4);
								Object.defineProperty(rsc4, symbolDispose, {
									writable: !0,
									value: function() {
										finalizationRegistry7.unregister(rsc4);
										let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable7, handle5);
										rsc4[symbolDispose] = emptyFunc;
										rsc4[symbolRscHandle] = void 0;
										STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
											componentIdx: 0,
											dtor: exports0[26],
											rep: handleEntry.rep
										});
									}
								});
								variant7 = {
									tag: "ok",
									val: rsc4
								};
								break;
							case 1:
								var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant7 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.open-tab\"][Instruction::Return]", {
							funcName: "[method]context.open-tab",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant7;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextCookies;
		Context.prototype.cookies = function cookies() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextCookies",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(47);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.cookies\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.cookies",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextCookies(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base13 < 0 || len13 < 0 || len13 > 3355443 || base13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - base13) / 80)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base13 % 8 != 0) throw TypeError(`list pointer [${base13}] is not aligned to 8`);
						var result13 = [];
						for (let i = 0; i < len13; i++) {
							let base = base13 + i * 80;
							var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
							var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
							if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
							var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
							var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
							if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
							var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
							var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
							if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result5 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5));
							var bool6 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 32, !0);
							var bool7 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 33, !0);
							var bool8 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 34, !0);
							var ptr9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 36, !0) >>> 0;
							var len9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 40, !0) >>> 0;
							if (ptr9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - ptr9) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result9 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr9, len9));
							let variant10;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 48, !0)) {
								case 0:
									variant10 = void 0;
									break;
								case 1:
									variant10 = dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 56, !0);
									break;
								default: throw TypeError("invalid variant discriminant for option");
							}
							let variant12;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 64, !0)) {
								case 0:
									variant12 = void 0;
									break;
								case 1:
									var ptr11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 68, !0) >>> 0;
									var len11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 72, !0) >>> 0;
									if (ptr11 > memory0.buffer.byteLength || len11 > Math.floor((memory0.buffer.byteLength - ptr11) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant12 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr11, len11));
									break;
								default: throw TypeError("invalid variant discriminant for option");
							}
							result13.push({
								name: result2,
								value: result3,
								domain: result4,
								path: result5,
								hostOnly: bool6 == 0 ? !1 : bool6 == 1 || throwInvalidBool(),
								secure: bool7 == 0 ? !1 : bool7 == 1 || throwInvalidBool(),
								httpOnly: bool8 == 0 ? !1 : bool8 == 1 || throwInvalidBool(),
								sameSite: result9,
								expires: variant10,
								partitionKey: variant12
							});
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.cookies\"][Instruction::Return]", {
							funcName: "[method]context.cookies",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result13]);
						let retCopy = result13;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn2(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextExportStorageState;
		Context.prototype.exportStorageState = function exportStorageState() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextExportStorageState",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(48);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.export-storage-state\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.export-storage-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextExportStorageState(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base13 < 0 || len13 < 0 || len13 > 3355443 || base13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - base13) / 80)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base13 % 8 != 0) throw TypeError(`list pointer [${base13}] is not aligned to 8`);
						var result13 = [];
						for (let i = 0; i < len13; i++) {
							let base = base13 + i * 80;
							var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
							var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
							if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
							var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
							var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
							if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
							var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
							var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
							if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result5 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5));
							var bool6 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 32, !0);
							var bool7 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 33, !0);
							var bool8 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 34, !0);
							var ptr9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 36, !0) >>> 0;
							var len9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 40, !0) >>> 0;
							if (ptr9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - ptr9) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result9 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr9, len9));
							let variant10;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 48, !0)) {
								case 0:
									variant10 = void 0;
									break;
								case 1:
									variant10 = dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 56, !0);
									break;
								default: throw TypeError("invalid variant discriminant for option");
							}
							let variant12;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 64, !0)) {
								case 0:
									variant12 = void 0;
									break;
								case 1:
									var ptr11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 68, !0) >>> 0;
									var len11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 72, !0) >>> 0;
									if (ptr11 > memory0.buffer.byteLength || len11 > Math.floor((memory0.buffer.byteLength - ptr11) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant12 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr11, len11));
									break;
								default: throw TypeError("invalid variant discriminant for option");
							}
							result13.push({
								name: result2,
								value: result3,
								domain: result4,
								path: result5,
								hostOnly: bool6 == 0 ? !1 : bool6 == 1 || throwInvalidBool(),
								secure: bool7 == 0 ? !1 : bool7 == 1 || throwInvalidBool(),
								httpOnly: bool8 == 0 ? !1 : bool8 == 1 || throwInvalidBool(),
								sameSite: result9,
								expires: variant10,
								partitionKey: variant12
							});
						}
						var len18 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0);
						var base18 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
						if (base18 < 0 || len18 < 0 || len18 > 16777215 || base18 > memory0.buffer.byteLength || len18 > Math.floor((memory0.buffer.byteLength - base18) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base18 % 4 != 0) throw TypeError(`list pointer [${base18}] is not aligned to 4`);
						var result18 = [];
						for (let i = 0; i < len18; i++) {
							let base = base18 + i * 16;
							var ptr14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr14 > memory0.buffer.byteLength || len14 > Math.floor((memory0.buffer.byteLength - ptr14) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result14 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr14, len14));
							var len17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0);
							var base17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							if (base17 < 0 || len17 < 0 || len17 > 16777215 || base17 > memory0.buffer.byteLength || len17 > Math.floor((memory0.buffer.byteLength - base17) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
							if (base17 % 4 != 0) throw TypeError(`list pointer [${base17}] is not aligned to 4`);
							var result17 = [];
							for (let i = 0; i < len17; i++) {
								let base = base17 + i * 16;
								var ptr15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
								var len15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
								if (ptr15 > memory0.buffer.byteLength || len15 > Math.floor((memory0.buffer.byteLength - ptr15) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result15 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr15, len15));
								var ptr16 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
								var len16 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
								if (ptr16 > memory0.buffer.byteLength || len16 > Math.floor((memory0.buffer.byteLength - ptr16) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result16 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr16, len16));
								result17.push({
									key: result15,
									value: result16
								});
							}
							result18.push({
								origin: result14,
								entries: result17
							});
						}
						var len23 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 20, !0);
						var base23 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
						if (base23 < 0 || len23 < 0 || len23 > 16777215 || base23 > memory0.buffer.byteLength || len23 > Math.floor((memory0.buffer.byteLength - base23) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base23 % 4 != 0) throw TypeError(`list pointer [${base23}] is not aligned to 4`);
						var result23 = [];
						for (let i = 0; i < len23; i++) {
							let base = base23 + i * 16;
							var ptr19 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len19 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr19 > memory0.buffer.byteLength || len19 > Math.floor((memory0.buffer.byteLength - ptr19) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result19 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr19, len19));
							var len22 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0);
							var base22 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							if (base22 < 0 || len22 < 0 || len22 > 16777215 || base22 > memory0.buffer.byteLength || len22 > Math.floor((memory0.buffer.byteLength - base22) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
							if (base22 % 4 != 0) throw TypeError(`list pointer [${base22}] is not aligned to 4`);
							var result22 = [];
							for (let i = 0; i < len22; i++) {
								let base = base22 + i * 16;
								var ptr20 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
								var len20 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
								if (ptr20 > memory0.buffer.byteLength || len20 > Math.floor((memory0.buffer.byteLength - ptr20) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result20 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr20, len20));
								var ptr21 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
								var len21 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
								if (ptr21 > memory0.buffer.byteLength || len21 > Math.floor((memory0.buffer.byteLength - ptr21) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result21 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr21, len21));
								result22.push({
									key: result20,
									value: result21
								});
							}
							result23.push({
								origin: result19,
								entries: result22
							});
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.export-storage-state\"][Instruction::Return]", {
							funcName: "[method]context.export-storage-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([{
							cookies: result13,
							localStorage: result18,
							indexedDb: result23
						}]);
						let retCopy = {
							cookies: result13,
							localStorage: result18,
							indexedDb: result23
						};
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn3(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextImportStorageState;
		Context.prototype.importStorageState = function importStorageState(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextImportStorageState",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var { cookies: v2_0, localStorage: v2_1, indexedDb: v2_2 } = arg1;
						var vec12 = v2_0;
						var len12 = vec12.length;
						var result12 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 8, len12 * 80);
						result12 >>>= 0;
						if (result12 % 8 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result12 > memory0.buffer.byteLength || len12 > Math.floor((memory0.buffer.byteLength - result12) / 80)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result12 < 0 || len12 < 0 || len12 > 3355443 || result12 > memory0.buffer.byteLength || len12 > Math.floor((memory0.buffer.byteLength - result12) / 80)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec12.length; i++) {
							let e = vec12[i];
							let base = result12 + i * 80;
							var { name: v3_0, value: v3_1, domain: v3_2, path: v3_3, hostOnly: v3_4, secure: v3_5, httpOnly: v3_6, sameSite: v3_7, expires: v3_8, partitionKey: v3_9 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr4 = encodeRes.ptr;
							var len4 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len4, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr4, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_1, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr5 = encodeRes.ptr;
							var len5 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len5, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr5, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_2, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr6 = encodeRes.ptr;
							var len6 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 20, len6, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 16, ptr6, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_3, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr7 = encodeRes.ptr;
							var len7 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 28, len7, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 24, ptr7, !0);
							dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 32, +!!v3_4, !0);
							dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 33, +!!v3_5, !0);
							dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 34, +!!v3_6, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_7, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr8 = encodeRes.ptr;
							var len8 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 40, len8, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 36, ptr8, !0);
							var variant9 = v3_8;
							if (variant9 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 48, 0, !0);
							else {
								let e = variant9;
								dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 48, 1, !0);
								dataView(_jcoDataViewCacheContext, memory0).setBigInt64(base + 56, toInt64(_jcoStrictNumericContext, e), !0);
							}
							var variant11 = v3_9;
							if (variant11 == null) dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 64, 0, !0);
							else {
								let e = variant11;
								dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 64, 1, !0);
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr10 = encodeRes.ptr;
								var len10 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 72, len10, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 68, ptr10, !0);
							}
						}
						var vec19 = v2_1;
						var len19 = vec19.length;
						var result19 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len19 * 16);
						result19 >>>= 0;
						if (result19 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result19 > memory0.buffer.byteLength || len19 > Math.floor((memory0.buffer.byteLength - result19) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result19 < 0 || len19 < 0 || len19 > 16777215 || result19 > memory0.buffer.byteLength || len19 > Math.floor((memory0.buffer.byteLength - result19) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec19.length; i++) {
							let e = vec19[i];
							let base = result19 + i * 16;
							var { origin: v13_0, entries: v13_1 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v13_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr14 = encodeRes.ptr;
							var len14 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len14, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr14, !0);
							var vec18 = v13_1;
							var len18 = vec18.length;
							var result18 = ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							})(0, 0, 4, len18 * 16);
							result18 >>>= 0;
							if (result18 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
							if (result18 > memory0.buffer.byteLength || len18 > Math.floor((memory0.buffer.byteLength - result18) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
							if (result18 < 0 || len18 < 0 || len18 > 16777215 || result18 > memory0.buffer.byteLength || len18 > Math.floor((memory0.buffer.byteLength - result18) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
							for (let i = 0; i < vec18.length; i++) {
								let e = vec18[i];
								let base = result18 + i * 16;
								var { key: v15_0, value: v15_1 } = e;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v15_0, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr16 = encodeRes.ptr;
								var len16 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len16, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr16, !0);
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v15_1, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr17 = encodeRes.ptr;
								var len17 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len17, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr17, !0);
							}
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len18, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, result18, !0);
						}
						var vec26 = v2_2;
						var len26 = vec26.length;
						var result26 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len26 * 16);
						result26 >>>= 0;
						if (result26 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result26 > memory0.buffer.byteLength || len26 > Math.floor((memory0.buffer.byteLength - result26) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result26 < 0 || len26 < 0 || len26 > 16777215 || result26 > memory0.buffer.byteLength || len26 > Math.floor((memory0.buffer.byteLength - result26) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec26.length; i++) {
							let e = vec26[i];
							let base = result26 + i * 16;
							var { origin: v20_0, entries: v20_1 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v20_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr21 = encodeRes.ptr;
							var len21 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len21, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr21, !0);
							var vec25 = v20_1;
							var len25 = vec25.length;
							var result25 = ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							})(0, 0, 4, len25 * 16);
							result25 >>>= 0;
							if (result25 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
							if (result25 > memory0.buffer.byteLength || len25 > Math.floor((memory0.buffer.byteLength - result25) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
							if (result25 < 0 || len25 < 0 || len25 > 16777215 || result25 > memory0.buffer.byteLength || len25 > Math.floor((memory0.buffer.byteLength - result25) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
							for (let i = 0; i < vec25.length; i++) {
								let e = vec25[i];
								let base = result25 + i * 16;
								var { key: v22_0, value: v22_1 } = e;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v22_0, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr23 = encodeRes.ptr;
								var len23 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len23, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr23, !0);
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v22_1, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr24 = encodeRes.ptr;
								var len24 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len24, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr24, !0);
							}
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len25, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, result25, !0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.import-storage-state\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.import-storage-state",
							paramCount: 7,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextImportStorageState(handle0, result12, len12, result19, len19, result26, len26)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant28;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant28 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr27 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len27 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr27 > memory0.buffer.byteLength || len27 > Math.floor((memory0.buffer.byteLength - ptr27) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant28 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr27, len27))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.import-storage-state\"][Instruction::Return]", {
							funcName: "[method]context.import-storage-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant28;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextSetCookie;
		Context.prototype.setCookie = function setCookie(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextSetCookie",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(51);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr3 = encodeRes.ptr;
						var len3 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.set-cookie\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.set-cookie",
							paramCount: 5,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextSetCookie(handle0, ptr2, len2, ptr3, len3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var bool4 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0);
								variant6 = {
									tag: "ok",
									val: bool4 == 0 ? !1 : bool4 == 1 || throwInvalidBool()
								};
								break;
							case 1:
								var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant6 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.set-cookie\"][Instruction::Return]", {
							funcName: "[method]context.set-cookie",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextClearCookies;
		Context.prototype.clearCookies = function clearCookies() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextClearCookies",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-cookies\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.clear-cookies",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextClearCookies(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-cookies\"][Instruction::Return]", {
							funcName: "[method]context.clear-cookies",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextLocalStorage;
		Context.prototype.localStorage = function localStorage(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextLocalStorage",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(53);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.local-storage\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.local-storage",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextLocalStorage(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base5 < 0 || len5 < 0 || len5 > 16777215 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base5 % 4 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 4`);
						var result5 = [];
						for (let i = 0; i < len5; i++) {
							let base = base5 + i * 16;
							var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
							var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
							if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
							result5.push({
								key: result3,
								value: result4
							});
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.local-storage\"][Instruction::Return]", {
							funcName: "[method]context.local-storage",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result5]);
						let retCopy = result5;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn4(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextClearLocalStorage;
		Context.prototype.clearLocalStorage = function clearLocalStorage(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextClearLocalStorage",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-local-storage\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.clear-local-storage",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextClearLocalStorage(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-local-storage\"][Instruction::Return]", {
							funcName: "[method]context.clear-local-storage",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextAddInitScript;
		Context.prototype.addInitScript = function addInitScript(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextAddInitScript",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(2);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.add-init-script\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.add-init-script",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextAddInitScript(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.add-init-script\"][Instruction::Return]", {
							funcName: "[method]context.add-init-script",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([BigInt.asUintN(64, BigInt(ret))]);
						task.exit();
						return BigInt.asUintN(64, BigInt(ret));
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextRemoveInitScript;
		Context.prototype.removeInitScript = function removeInitScript(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextRemoveInitScript",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.remove-init-script\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.remove-init-script",
							paramCount: 2,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextRemoveInitScript(handle0, toUint64(_jcoStrictNumericContext, arg1))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.remove-init-script\"][Instruction::Return]", {
							funcName: "[method]context.remove-init-script",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextClearCache;
		Context.prototype.clearCache = function clearCache() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextClearCache",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-cache\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.clear-cache",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextClearCache(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.clear-cache\"][Instruction::Return]", {
							funcName: "[method]context.clear-cache",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextSetCacheDisabled;
		Context.prototype.setCacheDisabled = function setCacheDisabled(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextSetCacheDisabled",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.set-cache-disabled\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.set-cache-disabled",
							paramCount: 2,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextSetCacheDisabled(handle0, +!!arg1)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.set-cache-disabled\"][Instruction::Return]", {
							funcName: "[method]context.set-cache-disabled",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextTakeOpenedTabs;
		Context.prototype.takeOpenedTabs = function takeOpenedTabs() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextTakeOpenedTabs",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(56);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.take-opened-tabs\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.take-opened-tabs",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextTakeOpenedTabs(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base5 < 0 || len5 < 0 || len5 > 8388607 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 32)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base5 % 8 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 8`);
						var result5 = [];
						for (let i = 0; i < len5; i++) {
							let base = base5 + i * 32;
							let variant2;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 8, !0)) {
								case 0:
									variant2 = void 0;
									break;
								case 1:
									variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)));
									break;
								default: throw TypeError("invalid variant discriminant for option");
							}
							var handle4 = dataView(_jcoDataViewCacheContext, memory0).getInt32(base + 24, !0);
							var rsc3 = new.target === Tab ? this : Object.create(Tab.prototype);
							Object.defineProperty(rsc3, symbolRscHandle, {
								writable: !0,
								value: handle4
							});
							finalizationRegistry7.register(rsc3, handle4, rsc3);
							Object.defineProperty(rsc3, symbolDispose, {
								writable: !0,
								value: function() {
									finalizationRegistry7.unregister(rsc3);
									let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable7, handle4);
									rsc3[symbolDispose] = emptyFunc;
									rsc3[symbolRscHandle] = void 0;
									STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
										componentIdx: 0,
										dtor: exports0[26],
										rep: handleEntry.rep
									});
								}
							});
							result5.push({
								id: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
								opener: variant2,
								tab: rsc3
							});
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.take-opened-tabs\"][Instruction::Return]", {
							funcName: "[method]context.take-opened-tabs",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result5]);
						let retCopy = result5;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn5(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodContextTakeClosedTabs;
		Context.prototype.takeClosedTabs = function takeClosedTabs() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodContextTakeClosedTabs",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(57);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Context)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable9[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Context\" resource.");
						var handle0 = handleTable9[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.take-closed-tabs\"][Instruction::CallWasm] enter", {
							funcName: "[method]context.take-closed-tabs",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodContextTakeClosedTabs(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						if (ptr2 < 0 || len2 < 0 || len2 > 33554431 || ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 8)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (ptr2 % 8 != 0) throw TypeError(`list pointer [${ptr2}] is not aligned to 8`);
						var result2 = new BigUint64Array(memory0.buffer.slice(ptr2, ptr2 + len2 * 8));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]context.take-closed-tabs\"][Instruction::Return]", {
							funcName: "[method]context.take-closed-tabs",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result2]);
						let retCopy = result2;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn6(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090ConstructorTab;
		class Tab {
			constructor(arg0, arg1) {
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
				let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: 0,
					isAsync: !1,
					isManualAsync: !1,
					preserveFutureResult: !1,
					entryFnName: "engine090ConstructorTab",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "throw-result-err",
					callingWasmExport: !0
				});
				task.setCalleeIsAsync(!1);
				task.setFuncTypeIsAsync(!1);
				task.setReturnResultTypeIdx(46);
				task.enterSync();
				CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
				task.setReturnMemoryIdx(0);
				task.setReturnMemory(memory0);
				return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					taskID: task.id(),
					threadID,
					componentIdx: task.componentIdx(),
					fn: () => {
						try {
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr0 = encodeRes.ptr;
							var len0 = encodeRes.len;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr1 = encodeRes.ptr;
							var len1 = encodeRes.len;
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]tab\"][Instruction::CallWasm] enter", {
								funcName: "[constructor]tab",
								paramCount: 4,
								async: !1,
								postReturn: !0
							});
							let ret;
							try {
								ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
									taskID: task.id(),
									threadID,
									componentIdx: task.componentIdx(),
									fn: () => engine090ConstructorTab(ptr0, len0, ptr1, len1)
								});
							} catch (err) {
								_debugLog("[Instruction::CallWasm] error during sync call", {
									taskID: task.id(),
									err
								});
								getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
								task.setErrored(err);
								task.reject(err);
								task.exit();
								throw err;
							}
							task.endFirstSlice();
							let variant5;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
								case 0:
									var handle3 = dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0);
									var rsc2 = new.target === Tab ? this : Object.create(Tab.prototype);
									Object.defineProperty(rsc2, symbolRscHandle, {
										writable: !0,
										value: handle3
									});
									finalizationRegistry7.register(rsc2, handle3, rsc2);
									Object.defineProperty(rsc2, symbolDispose, {
										writable: !0,
										value: function() {
											finalizationRegistry7.unregister(rsc2);
											let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable7, handle3);
											rsc2[symbolDispose] = emptyFunc;
											rsc2[symbolRscHandle] = void 0;
											STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
												componentIdx: 0,
												dtor: exports0[26],
												rep: handleEntry.rep
											});
										}
									});
									variant5 = {
										tag: "ok",
										val: rsc2
									};
									break;
								case 1:
									var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
									var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
									if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant5 = {
										tag: "err",
										val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
									};
									break;
								default: throw TypeError("invalid variant discriminant for expected");
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]tab\"][Instruction::Return]", {
								funcName: "[constructor]tab",
								paramCount: 1,
								async: !1,
								postReturn: !0
							});
							let retCopy = variant5;
							task.resolve([retCopy]);
							let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							cstate.mayLeave = !1;
							try {
								postReturn0(ret);
							} catch (err) {
								err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
								task.reject(err);
								throw err;
							}
							cstate.mayLeave = !0;
							task.exit();
							if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
							return retCopy.val;
						} catch (err) {
							if (!task.isResolvedState()) {
								task.setErrored(err);
								task.reject(err);
							}
							task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
							throw err;
						}
					}
				});
			}
		}
		let engine090MethodTabMount;
		Tab.prototype.mount = function mount(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabMount",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr3 = encodeRes.ptr;
						var len3 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.mount\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.mount",
							paramCount: 5,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabMount(handle0, ptr2, len2, ptr3, len3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant5 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.mount\"][Instruction::Return]", {
							funcName: "[method]tab.mount",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabGoto;
		Tab.prototype.goto = function goto(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabGoto",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(60);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.goto\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.goto",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabGoto(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let enum3;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										enum3 = "cross-document";
										break;
									case 1:
										enum3 = "fragment";
										break;
									default: throw TypeError("invalid discriminant specified for GotoOutcome");
								}
								variant5 = {
									tag: "ok",
									val: enum3
								};
								break;
							}
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.goto\"][Instruction::Return]", {
							funcName: "[method]tab.goto",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabBack;
		Tab.prototype.back = function back() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabBack",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(51);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.back\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.back",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabBack(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var bool2 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0);
								variant4 = {
									tag: "ok",
									val: bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.back\"][Instruction::Return]", {
							funcName: "[method]tab.back",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabForward;
		Tab.prototype.forward = function forward() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabForward",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(51);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.forward\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.forward",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabForward(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var bool2 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0);
								variant4 = {
									tag: "ok",
									val: bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.forward\"][Instruction::Return]", {
							funcName: "[method]tab.forward",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabReload;
		Tab.prototype.reload = function reload() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabReload",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.reload\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.reload",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabReload(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant3;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant3 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant3 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.reload\"][Instruction::Return]", {
							funcName: "[method]tab.reload",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant3;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabCanGoBack;
		Tab.prototype.canGoBack = function canGoBack() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabCanGoBack",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.can-go-back\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.can-go-back",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabCanGoBack(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool2 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.can-go-back\"][Instruction::Return]", {
							funcName: "[method]tab.can-go-back",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()]);
						task.exit();
						return bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabCanGoForward;
		Tab.prototype.canGoForward = function canGoForward() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabCanGoForward",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.can-go-forward\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.can-go-forward",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabCanGoForward(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool2 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.can-go-forward\"][Instruction::Return]", {
							funcName: "[method]tab.can-go-forward",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()]);
						task.exit();
						return bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabOwner;
		Tab.prototype.owner = function owner() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabOwner",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(2);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.owner\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.owner",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabOwner(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.owner\"][Instruction::Return]", {
							funcName: "[method]tab.owner",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([BigInt.asUintN(64, BigInt(ret))]);
						task.exit();
						return BigInt.asUintN(64, BigInt(ret));
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabUrl;
		Tab.prototype.url = function url() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabUrl",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.url\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.url",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabUrl(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.url\"][Instruction::Return]", {
							funcName: "[method]tab.url",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabLastResponse;
		Tab.prototype.lastResponse = function lastResponse() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabLastResponse",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(63);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.last-response\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.last-response",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabLastResponse(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant6 = void 0;
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 20, !0);
								var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
								if (base5 < 0 || len5 < 0 || len5 > 16777215 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base5 % 4 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 4`);
								var result5 = [];
								for (let i = 0; i < len5; i++) {
									let base = base5 + i * 16;
									var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
									var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
									if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
									var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
									var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
									if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
									result5.push({
										name: result3,
										value: result4
									});
								}
								variant6 = {
									url: result2,
									status: clampGuest(dataView(_jcoDataViewCacheContext, memory0).getUint16((ret >>> 0) + 12, !0), 0, 65535),
									headers: result5
								};
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.last-response\"][Instruction::Return]", {
							funcName: "[method]tab.last-response",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([variant6]);
						let retCopy = variant6;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn8(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabAddInitScript;
		Tab.prototype.addInitScript = function addInitScript(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabAddInitScript",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(2);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.add-init-script\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.add-init-script",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabAddInitScript(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.add-init-script\"][Instruction::Return]", {
							funcName: "[method]tab.add-init-script",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([BigInt.asUintN(64, BigInt(ret))]);
						task.exit();
						return BigInt.asUintN(64, BigInt(ret));
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabRemoveInitScript;
		Tab.prototype.removeInitScript = function removeInitScript(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabRemoveInitScript",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.remove-init-script\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.remove-init-script",
							paramCount: 2,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabRemoveInitScript(handle0, toUint64(_jcoStrictNumericContext, arg1))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.remove-init-script\"][Instruction::Return]", {
							funcName: "[method]tab.remove-init-script",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabAddBinding;
		Tab.prototype.addBinding = function addBinding(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabAddBinding",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.add-binding\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.add-binding",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabAddBinding(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.add-binding\"][Instruction::Return]", {
							funcName: "[method]tab.add-binding",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabEval;
		Tab.prototype.eval = function $eval(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabEval",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.eval",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabEval(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval\"][Instruction::Return]", {
							funcName: "[method]tab.eval",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabEvalBounded;
		Tab.prototype.evalBounded = function evalBounded(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabEvalBounded",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-bounded\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.eval-bounded",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabEvalBounded(handle0, ptr2, len2, toUint64(_jcoStrictNumericContext, arg2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-bounded\"][Instruction::Return]", {
							funcName: "[method]tab.eval-bounded",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabEvalIn;
		Tab.prototype.evalIn = function evalIn(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabEvalIn",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-in\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.eval-in",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabEvalIn(handle0, toUint64(_jcoStrictNumericContext, arg1), ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-in\"][Instruction::Return]", {
							funcName: "[method]tab.eval-in",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabEvalBoundedIn;
		Tab.prototype.evalBoundedIn = function evalBoundedIn(arg1, arg2, arg3) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabEvalBoundedIn",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-bounded-in\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.eval-bounded-in",
							paramCount: 5,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabEvalBoundedIn(handle0, toUint64(_jcoStrictNumericContext, arg1), ptr2, len2, toUint64(_jcoStrictNumericContext, arg3))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.eval-bounded-in\"][Instruction::Return]", {
							funcName: "[method]tab.eval-bounded-in",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabFrames;
		Tab.prototype.frames = function frames() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabFrames",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(68);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.frames\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.frames",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabFrames(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								var base4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								if (base4 < 0 || len4 < 0 || len4 > 8388607 || base4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - base4) / 32)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base4 % 8 != 0) throw TypeError(`list pointer [${base4}] is not aligned to 8`);
								var result4 = [];
								for (let i = 0; i < len4; i++) {
									let base = base4 + i * 32;
									let variant2;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 8, !0)) {
										case 0:
											variant2 = void 0;
											break;
										case 1:
											variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)));
											break;
										default: throw TypeError("invalid variant discriminant for option");
									}
									var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
									var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
									if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
									result4.push({
										id: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
										parent: variant2,
										url: result3
									});
								}
								variant6 = {
									tag: "ok",
									val: result4
								};
								break;
							case 1:
								var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant6 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.frames\"][Instruction::Return]", {
							funcName: "[method]tab.frames",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn9(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabContentSize;
		Tab.prototype.contentSize = function contentSize(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabContentSize",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(69);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.content-size\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.content-size",
							paramCount: 2,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabContentSize(handle0, toUint64(_jcoStrictNumericContext, arg1))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant3;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant3 = {
									tag: "ok",
									val: {
										width: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 8, !0),
										height: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 16, !0)
									}
								};
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant3 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.content-size\"][Instruction::Return]", {
							funcName: "[method]tab.content-size",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant3;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn10(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabDocumentGeneration;
		Tab.prototype.documentGeneration = function documentGeneration(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabDocumentGeneration",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(70);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.document-generation\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.document-generation",
							paramCount: 2,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabDocumentGeneration(handle0, toUint64(_jcoStrictNumericContext, arg1))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant3;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant3 = {
									tag: "ok",
									val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)))
								};
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant3 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.document-generation\"][Instruction::Return]", {
							funcName: "[method]tab.document-generation",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant3;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn10(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabAxTree;
		Tab.prototype.axTree = function axTree(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabAxTree",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(72);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var variant5 = arg1;
						let variant5_0;
						let variant5_1;
						let variant5_2;
						let variant5_3;
						let variant5_4;
						let variant5_5;
						let variant5_6;
						let variant5_7;
						let variant5_8;
						if (variant5 == null) {
							variant5_0 = 0;
							variant5_1 = 0;
							variant5_2 = 0n;
							variant5_3 = 0n;
							variant5_4 = 0n;
							variant5_5 = 0;
							variant5_6 = 0;
							variant5_7 = 0;
							variant5_8 = 0;
						} else {
							var { root: v2_0, includeIgnored: v2_1, includeText: v2_2, maxNodes: v2_3, includeFrames: v2_4 } = variant5;
							var variant4 = v2_0;
							let variant4_0;
							let variant4_1;
							let variant4_2;
							let variant4_3;
							if (variant4 == null) {
								variant4_0 = 0;
								variant4_1 = 0n;
								variant4_2 = 0n;
								variant4_3 = 0n;
							} else {
								var { frame: v3_0, node: v3_1, documentGeneration: v3_2 } = variant4;
								variant4_0 = 1;
								variant4_1 = toUint64(_jcoStrictNumericContext, v3_0);
								variant4_2 = toUint64(_jcoStrictNumericContext, v3_1);
								variant4_3 = toUint64(_jcoStrictNumericContext, v3_2);
							}
							variant5_0 = 1;
							variant5_1 = variant4_0;
							variant5_2 = variant4_1;
							variant5_3 = variant4_2;
							variant5_4 = variant4_3;
							variant5_5 = +!!v2_1;
							variant5_6 = +!!v2_2;
							variant5_7 = toUint32(_jcoStrictNumericContext, v2_3);
							variant5_8 = +!!v2_4;
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.ax-tree\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.ax-tree",
							paramCount: 10,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabAxTree(handle0, variant5_0, variant5_1, variant5_2, variant5_3, variant5_4, variant5_5, variant5_6, variant5_7, variant5_8)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant26;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let variant6;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant6 = void 0;
										break;
									case 1:
										variant6 = {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 16, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 24, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 32, !0)))
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								var len23 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 44, !0);
								var base23 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 40, !0) >>> 0;
								if (base23 < 0 || len23 < 0 || len23 > 2236962 || base23 > memory0.buffer.byteLength || len23 > Math.floor((memory0.buffer.byteLength - base23) / 120)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base23 % 8 != 0) throw TypeError(`list pointer [${base23}] is not aligned to 8`);
								var result23 = [];
								for (let i = 0; i < len23; i++) {
									let base = base23 + i * 120;
									var bool7 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 24, !0);
									var ptr8 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
									var len8 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 32, !0) >>> 0;
									if (ptr8 > memory0.buffer.byteLength || len8 > Math.floor((memory0.buffer.byteLength - ptr8) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result8 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr8, len8));
									let variant10;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 36, !0)) {
										case 0:
											variant10 = void 0;
											break;
										case 1:
											var ptr9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 40, !0) >>> 0;
											var len9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 44, !0) >>> 0;
											if (ptr9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - ptr9) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant10 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr9, len9));
											break;
										default: throw TypeError("invalid variant discriminant for option");
									}
									let variant12;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 48, !0)) {
										case 0:
											variant12 = void 0;
											break;
										case 1:
											var ptr11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 52, !0) >>> 0;
											var len11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 56, !0) >>> 0;
											if (ptr11 > memory0.buffer.byteLength || len11 > Math.floor((memory0.buffer.byteLength - ptr11) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant12 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr11, len11));
											break;
										default: throw TypeError("invalid variant discriminant for option");
									}
									let variant14;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 60, !0)) {
										case 0:
											variant14 = void 0;
											break;
										case 1:
											var ptr13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 64, !0) >>> 0;
											var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 68, !0) >>> 0;
											if (ptr13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - ptr13) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant14 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr13, len13));
											break;
										default: throw TypeError("invalid variant discriminant for option");
									}
									var len20 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 76, !0);
									var base20 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 72, !0) >>> 0;
									if (base20 < 0 || len20 < 0 || len20 > 11184810 || base20 > memory0.buffer.byteLength || len20 > Math.floor((memory0.buffer.byteLength - base20) / 24)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
									if (base20 % 8 != 0) throw TypeError(`list pointer [${base20}] is not aligned to 8`);
									var result20 = [];
									for (let i = 0; i < len20; i++) {
										let base = base20 + i * 24;
										var ptr15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
										var len15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
										if (ptr15 > memory0.buffer.byteLength || len15 > Math.floor((memory0.buffer.byteLength - ptr15) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										var result15 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr15, len15));
										let variant19;
										switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 8, !0)) {
											case 0:
												var bool16 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 16, !0);
												variant19 = {
													tag: "flag",
													val: bool16 == 0 ? !1 : bool16 == 1 || throwInvalidBool()
												};
												break;
											case 1:
												variant19 = {
													tag: "integer",
													val: dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)
												};
												break;
											case 2:
												variant19 = {
													tag: "number",
													val: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 16, !0)
												};
												break;
											case 3:
												var ptr17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
												var len17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
												if (ptr17 > memory0.buffer.byteLength || len17 > Math.floor((memory0.buffer.byteLength - ptr17) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
												variant19 = {
													tag: "text",
													val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr17, len17))
												};
												break;
											case 4:
												var ptr18 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
												var len18 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0);
												if (ptr18 < 0 || len18 < 0 || len18 > 33554431 || ptr18 > memory0.buffer.byteLength || len18 > Math.floor((memory0.buffer.byteLength - ptr18) / 8)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
												if (ptr18 % 8 != 0) throw TypeError(`list pointer [${ptr18}] is not aligned to 8`);
												variant19 = {
													tag: "nodes",
													val: new BigUint64Array(memory0.buffer.slice(ptr18, ptr18 + len18 * 8))
												};
												break;
											default: throw TypeError("invalid variant discriminant for AxPropertyValue");
										}
										result20.push({
											name: result15,
											value: variant19
										});
									}
									let variant21;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 80, !0)) {
										case 0:
											variant21 = void 0;
											break;
										case 1:
											variant21 = {
												frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 88, !0))),
												node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 96, !0))),
												documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 104, !0)))
											};
											break;
										default: throw TypeError("invalid variant discriminant for option");
									}
									var len22 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 116, !0);
									var base22 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 112, !0) >>> 0;
									if (base22 < 0 || len22 < 0 || len22 > 11184810 || base22 > memory0.buffer.byteLength || len22 > Math.floor((memory0.buffer.byteLength - base22) / 24)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
									if (base22 % 8 != 0) throw TypeError(`list pointer [${base22}] is not aligned to 8`);
									var result22 = [];
									for (let i = 0; i < len22; i++) {
										let base = base22 + i * 24;
										result22.push({
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
										});
									}
									result23.push({
										handle: {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
										},
										ignored: bool7 == 0 ? !1 : bool7 == 1 || throwInvalidBool(),
										role: result8,
										name: variant10,
										description: variant12,
										value: variant14,
										properties: result20,
										parent: variant21,
										children: result22
									});
								}
								var bool24 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 48, !0);
								variant26 = {
									tag: "ok",
									val: {
										root: variant6,
										nodes: result23,
										truncated: bool24 == 0 ? !1 : bool24 == 1 || throwInvalidBool(),
										mutationEpoch: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 56, !0)))
									}
								};
								break;
							}
							case 1:
								var ptr25 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len25 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr25 > memory0.buffer.byteLength || len25 > Math.floor((memory0.buffer.byteLength - ptr25) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant26 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr25, len25))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.ax-tree\"][Instruction::Return]", {
							funcName: "[method]tab.ax-tree",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant26;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn11(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabAxNode;
		Tab.prototype.axNode = function axNode(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabAxNode",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(74);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.ax-node\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.ax-node",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabAxNode(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant21;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								var bool3 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 32, !0);
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 36, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 40, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
								let variant6;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 44, !0)) {
									case 0:
										variant6 = void 0;
										break;
									case 1:
										var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 48, !0) >>> 0;
										var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 52, !0) >>> 0;
										if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant6 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5));
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								let variant8;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 56, !0)) {
									case 0:
										variant8 = void 0;
										break;
									case 1:
										var ptr7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 60, !0) >>> 0;
										var len7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 64, !0) >>> 0;
										if (ptr7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - ptr7) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant8 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr7, len7));
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								let variant10;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 68, !0)) {
									case 0:
										variant10 = void 0;
										break;
									case 1:
										var ptr9 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 72, !0) >>> 0;
										var len9 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 76, !0) >>> 0;
										if (ptr9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - ptr9) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant10 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr9, len9));
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								var len16 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 84, !0);
								var base16 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 80, !0) >>> 0;
								if (base16 < 0 || len16 < 0 || len16 > 11184810 || base16 > memory0.buffer.byteLength || len16 > Math.floor((memory0.buffer.byteLength - base16) / 24)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base16 % 8 != 0) throw TypeError(`list pointer [${base16}] is not aligned to 8`);
								var result16 = [];
								for (let i = 0; i < len16; i++) {
									let base = base16 + i * 24;
									var ptr11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
									var len11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
									if (ptr11 > memory0.buffer.byteLength || len11 > Math.floor((memory0.buffer.byteLength - ptr11) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result11 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr11, len11));
									let variant15;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 8, !0)) {
										case 0:
											var bool12 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 16, !0);
											variant15 = {
												tag: "flag",
												val: bool12 == 0 ? !1 : bool12 == 1 || throwInvalidBool()
											};
											break;
										case 1:
											variant15 = {
												tag: "integer",
												val: dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)
											};
											break;
										case 2:
											variant15 = {
												tag: "number",
												val: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 16, !0)
											};
											break;
										case 3:
											var ptr13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - ptr13) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant15 = {
												tag: "text",
												val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr13, len13))
											};
											break;
										case 4:
											var ptr14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0);
											if (ptr14 < 0 || len14 < 0 || len14 > 33554431 || ptr14 > memory0.buffer.byteLength || len14 > Math.floor((memory0.buffer.byteLength - ptr14) / 8)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
											if (ptr14 % 8 != 0) throw TypeError(`list pointer [${ptr14}] is not aligned to 8`);
											variant15 = {
												tag: "nodes",
												val: new BigUint64Array(memory0.buffer.slice(ptr14, ptr14 + len14 * 8))
											};
											break;
										default: throw TypeError("invalid variant discriminant for AxPropertyValue");
									}
									result16.push({
										name: result11,
										value: variant15
									});
								}
								let variant17;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 88, !0)) {
									case 0:
										variant17 = void 0;
										break;
									case 1:
										variant17 = {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 96, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 104, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 112, !0)))
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								var len18 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 124, !0);
								var base18 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 120, !0) >>> 0;
								if (base18 < 0 || len18 < 0 || len18 > 11184810 || base18 > memory0.buffer.byteLength || len18 > Math.floor((memory0.buffer.byteLength - base18) / 24)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base18 % 8 != 0) throw TypeError(`list pointer [${base18}] is not aligned to 8`);
								var result18 = [];
								for (let i = 0; i < len18; i++) {
									let base = base18 + i * 24;
									result18.push({
										frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
										node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))),
										documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
									});
								}
								variant21 = {
									tag: "ok",
									val: {
										handle: {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 16, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 24, !0)))
										},
										ignored: bool3 == 0 ? !1 : bool3 == 1 || throwInvalidBool(),
										role: result4,
										name: variant6,
										description: variant8,
										value: variant10,
										properties: result16,
										parent: variant17,
										children: result18
									}
								};
								break;
							}
							case 1: {
								let variant20;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant20 = { tag: "stale" };
										break;
									case 1:
										variant20 = { tag: "missing" };
										break;
									case 2:
										var ptr19 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										var len19 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
										if (ptr19 > memory0.buffer.byteLength || len19 > Math.floor((memory0.buffer.byteLength - ptr19) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant20 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr19, len19))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant21 = {
									tag: "err",
									val: variant20
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.ax-node\"][Instruction::Return]", {
							funcName: "[method]tab.ax-node",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant21;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn12(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabNodeBox;
		Tab.prototype.nodeBox = function nodeBox(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabNodeBox",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(75);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-box\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.node-box",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabNodeBox(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let variant3;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant3 = void 0;
										break;
									case 1:
										variant3 = {
											x: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 16, !0),
											y: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 24, !0),
											width: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 32, !0),
											height: dataView(_jcoDataViewCacheContext, memory0).getFloat64((ret >>> 0) + 40, !0)
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								variant6 = {
									tag: "ok",
									val: variant3
								};
								break;
							}
							case 1: {
								let variant5;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant5 = { tag: "stale" };
										break;
									case 1:
										variant5 = { tag: "missing" };
										break;
									case 2:
										var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
										if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant5 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant6 = {
									tag: "err",
									val: variant5
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-box\"][Instruction::Return]", {
							funcName: "[method]tab.node-box",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn13(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabNodeQuads;
		Tab.prototype.nodeQuads = function nodeQuads(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabNodeQuads",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(76);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-quads\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.node-quads",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabNodeQuads(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								var base3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								if (base3 < 0 || len3 < 0 || len3 > 8388607 || base3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - base3) / 32)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base3 % 8 != 0) throw TypeError(`list pointer [${base3}] is not aligned to 8`);
								var result3 = [];
								for (let i = 0; i < len3; i++) {
									let base = base3 + i * 32;
									result3.push({
										x: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 0, !0),
										y: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 8, !0),
										width: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 16, !0),
										height: dataView(_jcoDataViewCacheContext, memory0).getFloat64(base + 24, !0)
									});
								}
								variant6 = {
									tag: "ok",
									val: result3
								};
								break;
							case 1: {
								let variant5;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										variant5 = { tag: "stale" };
										break;
									case 1:
										variant5 = { tag: "missing" };
										break;
									case 2:
										var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
										var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant5 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant6 = {
									tag: "err",
									val: variant5
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-quads\"][Instruction::Return]", {
							funcName: "[method]tab.node-quads",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn14(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabNodeState;
		Tab.prototype.nodeState = function nodeState(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabNodeState",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(77);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-state\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.node-state",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabNodeState(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant24;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 20, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
								var bool5 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 24, !0);
								var bool6 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 25, !0);
								var bool7 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 26, !0);
								var bool8 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 27, !0);
								var bool9 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 28, !0);
								var bool10 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 29, !0);
								var bool11 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 30, !0);
								var bool12 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 31, !0);
								let variant14;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 32, !0)) {
									case 0:
										variant14 = void 0;
										break;
									case 1:
										var ptr13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 36, !0) >>> 0;
										var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 40, !0) >>> 0;
										if (ptr13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - ptr13) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant14 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr13, len13));
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								let variant16;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 44, !0)) {
									case 0:
										variant16 = void 0;
										break;
									case 1:
										var bool15 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 45, !0);
										variant16 = bool15 == 0 ? !1 : bool15 == 1 || throwInvalidBool();
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								let variant18;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 46, !0)) {
									case 0:
										variant18 = void 0;
										break;
									case 1:
										var bool17 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 47, !0);
										variant18 = bool17 == 0 ? !1 : bool17 == 1 || throwInvalidBool();
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								let variant20;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 48, !0)) {
									case 0:
										variant20 = void 0;
										break;
									case 1:
										var bool19 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 49, !0);
										variant20 = bool19 == 0 ? !1 : bool19 == 1 || throwInvalidBool();
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								var bool21 = dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 50, !0);
								variant24 = {
									tag: "ok",
									val: {
										nodeType: clampGuest(dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0), 0, 255),
										tagName: result3,
										namespace: result4,
										connected: bool5 == 0 ? !1 : bool5 == 1 || throwInvalidBool(),
										inShadowTree: bool6 == 0 ? !1 : bool6 == 1 || throwInvalidBool(),
										hasShadowRoot: bool7 == 0 ? !1 : bool7 == 1 || throwInvalidBool(),
										visible: bool8 == 0 ? !1 : bool8 == 1 || throwInvalidBool(),
										enabled: bool9 == 0 ? !1 : bool9 == 1 || throwInvalidBool(),
										editable: bool10 == 0 ? !1 : bool10 == 1 || throwInvalidBool(),
										focusable: bool11 == 0 ? !1 : bool11 == 1 || throwInvalidBool(),
										focused: bool12 == 0 ? !1 : bool12 == 1 || throwInvalidBool(),
										value: variant14,
										checked: variant16,
										indeterminate: variant18,
										selected: variant20,
										invalid: bool21 == 0 ? !1 : bool21 == 1 || throwInvalidBool()
									}
								};
								break;
							}
							case 1: {
								let variant23;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										variant23 = { tag: "stale" };
										break;
									case 1:
										variant23 = { tag: "missing" };
										break;
									case 2:
										var ptr22 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
										var len22 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										if (ptr22 > memory0.buffer.byteLength || len22 > Math.floor((memory0.buffer.byteLength - ptr22) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant23 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr22, len22))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant24 = {
									tag: "err",
									val: variant23
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-state\"][Instruction::Return]", {
							funcName: "[method]tab.node-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant24;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn15(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabNodeAttributes;
		Tab.prototype.nodeAttributes = function nodeAttributes(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabNodeAttributes",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(78);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-attributes\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.node-attributes",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabNodeAttributes(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant8;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								if (base5 < 0 || len5 < 0 || len5 > 16777215 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base5 % 4 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 4`);
								var result5 = [];
								for (let i = 0; i < len5; i++) {
									let base = base5 + i * 16;
									var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
									var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
									if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
									var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
									var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
									if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
									result5.push([result3, result4]);
								}
								variant8 = {
									tag: "ok",
									val: result5
								};
								break;
							case 1: {
								let variant7;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										variant7 = { tag: "stale" };
										break;
									case 1:
										variant7 = { tag: "missing" };
										break;
									case 2:
										var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
										var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant7 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant8 = {
									tag: "err",
									val: variant7
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.node-attributes\"][Instruction::Return]", {
							funcName: "[method]tab.node-attributes",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant8;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn16(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabScrollIntoView;
		Tab.prototype.scrollIntoView = function scrollIntoView(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabScrollIntoView",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(79);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.scroll-into-view\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.scroll-into-view",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabScrollIntoView(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant5 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1: {
								let variant4;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										variant4 = { tag: "stale" };
										break;
									case 1:
										variant4 = { tag: "missing" };
										break;
									case 2:
										var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
										var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant4 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant5 = {
									tag: "err",
									val: variant4
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.scroll-into-view\"][Instruction::Return]", {
							funcName: "[method]tab.scroll-into-view",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn17(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabFocusNode;
		Tab.prototype.focusNode = function focusNode(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabFocusNode",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(80);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = arg1;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.focus-node\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.focus-node",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabFocusNode(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint64(_jcoStrictNumericContext, v2_1), toUint64(_jcoStrictNumericContext, v2_2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let variant3;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant3 = void 0;
										break;
									case 1:
										variant3 = {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 16, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 24, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 32, !0)))
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								variant6 = {
									tag: "ok",
									val: variant3
								};
								break;
							}
							case 1: {
								let variant5;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant5 = { tag: "stale" };
										break;
									case 1:
										variant5 = { tag: "missing" };
										break;
									case 2:
										var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
										if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant5 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant6 = {
									tag: "err",
									val: variant5
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.focus-node\"][Instruction::Return]", {
							funcName: "[method]tab.focus-node",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn13(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabHitTest;
		Tab.prototype.hitTest = function hitTest(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabHitTest",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(82);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.hit-test\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.hit-test",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabHitTest(handle0, +arg1, +arg2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let variant2;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant2 = void 0;
										break;
									case 1:
										variant2 = {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 16, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 24, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 32, !0)))
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								variant4 = {
									tag: "ok",
									val: variant2
								};
								break;
							}
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.hit-test\"][Instruction::Return]", {
							funcName: "[method]tab.hit-test",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn10(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabQuerySelector;
		Tab.prototype.querySelector = function querySelector(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabQuerySelector",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(80);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var variant3 = arg1;
						let variant3_0;
						let variant3_1;
						let variant3_2;
						let variant3_3;
						if (variant3 == null) {
							variant3_0 = 0;
							variant3_1 = 0n;
							variant3_2 = 0n;
							variant3_3 = 0n;
						} else {
							var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = variant3;
							variant3_0 = 1;
							variant3_1 = toUint64(_jcoStrictNumericContext, v2_0);
							variant3_2 = toUint64(_jcoStrictNumericContext, v2_1);
							variant3_3 = toUint64(_jcoStrictNumericContext, v2_2);
						}
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr4 = encodeRes.ptr;
						var len4 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.query-selector\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.query-selector",
							paramCount: 7,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabQuerySelector(handle0, variant3_0, variant3_1, variant3_2, variant3_3, ptr4, len4)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant8;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0: {
								let variant5;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant5 = void 0;
										break;
									case 1:
										variant5 = {
											frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 16, !0))),
											node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 24, !0))),
											documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 32, !0)))
										};
										break;
									default: throw TypeError("invalid variant discriminant for option");
								}
								variant8 = {
									tag: "ok",
									val: variant5
								};
								break;
							}
							case 1: {
								let variant7;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 8, !0)) {
									case 0:
										variant7 = { tag: "stale" };
										break;
									case 1:
										variant7 = { tag: "missing" };
										break;
									case 2:
										var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
										if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant7 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant8 = {
									tag: "err",
									val: variant7
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.query-selector\"][Instruction::Return]", {
							funcName: "[method]tab.query-selector",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant8;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn13(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabQuerySelectorAll;
		Tab.prototype.querySelectorAll = function querySelectorAll(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabQuerySelectorAll",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(84);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var variant3 = arg1;
						let variant3_0;
						let variant3_1;
						let variant3_2;
						let variant3_3;
						if (variant3 == null) {
							variant3_0 = 0;
							variant3_1 = 0n;
							variant3_2 = 0n;
							variant3_3 = 0n;
						} else {
							var { frame: v2_0, node: v2_1, documentGeneration: v2_2 } = variant3;
							variant3_0 = 1;
							variant3_1 = toUint64(_jcoStrictNumericContext, v2_0);
							variant3_2 = toUint64(_jcoStrictNumericContext, v2_1);
							variant3_3 = toUint64(_jcoStrictNumericContext, v2_2);
						}
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr4 = encodeRes.ptr;
						var len4 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.query-selector-all\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.query-selector-all",
							paramCount: 7,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabQuerySelectorAll(handle0, variant3_0, variant3_1, variant3_2, variant3_3, ptr4, len4)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant8;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								if (base5 < 0 || len5 < 0 || len5 > 11184810 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 24)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base5 % 8 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 8`);
								var result5 = [];
								for (let i = 0; i < len5; i++) {
									let base = base5 + i * 24;
									result5.push({
										frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
										node: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))),
										documentGeneration: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
									});
								}
								variant8 = {
									tag: "ok",
									val: result5
								};
								break;
							case 1: {
								let variant7;
								switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 4, !0)) {
									case 0:
										variant7 = { tag: "stale" };
										break;
									case 1:
										variant7 = { tag: "missing" };
										break;
									case 2:
										var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
										var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
										if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										variant7 = {
											tag: "failed",
											val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6))
										};
										break;
									default: throw TypeError("invalid variant discriminant for DomError");
								}
								variant8 = {
									tag: "err",
									val: variant7
								};
								break;
							}
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.query-selector-all\"][Instruction::Return]", {
							funcName: "[method]tab.query-selector-all",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant8;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn18(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetFileInput;
		Tab.prototype.setFileInput = function setFileInput(arg1, arg2, arg3) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetFileInput",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						var vec7 = arg2;
						var len7 = vec7.length;
						var result7 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 8, len7 * 32);
						result7 >>>= 0;
						if (result7 % 8 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - result7) / 32)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result7 < 0 || len7 < 0 || len7 > 8388607 || result7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - result7) / 32)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec7.length; i++) {
							let e = vec7[i];
							let base = result7 + i * 32;
							var { name: v3_0, data: v3_1, mimeType: v3_2, lastModified: v3_3 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr4 = encodeRes.ptr;
							var len4 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len4, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr4, !0);
							var val5 = v3_1;
							var len5 = Array.isArray(val5) ? val5.length : val5.byteLength;
							var ptr5 = ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							})(0, 0, 1, len5 * 1);
							ptr5 >>>= 0;
							if (ptr5 % 1 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
							if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
							let valData5;
							let valLenBytes5 = len5 * 1;
							if (Array.isArray(val5)) {
								let offset = 0;
								let dv5 = new DataView(memory0.buffer);
								for (let v of val5) {
									_requireValidNumericPrimitive.bind(null, "u8")(v);
									dv5.setUint8(ptr5 + offset, v, !0);
									offset += 1;
								}
							} else {
								valData5 = new Uint8Array(val5.buffer || val5, val5.byteOffset, valLenBytes5);
								new Uint8Array(memory0.buffer, ptr5, valLenBytes5).set(valData5);
							}
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len5, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr5, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v3_2, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr6 = encodeRes.ptr;
							var len6 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 20, len6, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 16, ptr6, !0);
							dataView(_jcoDataViewCacheContext, memory0).setBigInt64(base + 24, toUint64(_jcoStrictNumericContext, v3_3), !0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-file-input\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-file-input",
							paramCount: 6,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetFileInput(handle0, ptr2, len2, result7, len7, +!!arg3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant9;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant9 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr8 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len8 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr8 > memory0.buffer.byteLength || len8 > Math.floor((memory0.buffer.byteLength - ptr8) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant9 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr8, len8))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-file-input\"][Instruction::Return]", {
							funcName: "[method]tab.set-file-input",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant9;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetExtraHeaders;
		Tab.prototype.setExtraHeaders = function setExtraHeaders(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetExtraHeaders",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var vec5 = arg1;
						var len5 = vec5.length;
						var result5 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len5 * 16);
						result5 >>>= 0;
						if (result5 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - result5) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result5 < 0 || len5 < 0 || len5 > 16777215 || result5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - result5) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec5.length; i++) {
							let e = vec5[i];
							let base = result5 + i * 16;
							var { name: v2_0, value: v2_1 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v2_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr3 = encodeRes.ptr;
							var len3 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len3, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr3, !0);
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v2_1, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr4 = encodeRes.ptr;
							var len4 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len4, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr4, !0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-extra-headers\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-extra-headers",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetExtraHeaders(handle0, result5, len5)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant7;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant7 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant7 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-extra-headers\"][Instruction::Return]", {
							funcName: "[method]tab.set-extra-headers",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant7;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetBlockedUrls;
		Tab.prototype.setBlockedUrls = function setBlockedUrls(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetBlockedUrls",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var vec3 = arg1;
						var len3 = vec3.length;
						var result3 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len3 * 8);
						result3 >>>= 0;
						if (result3 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 8)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result3 < 0 || len3 < 0 || len3 > 33554431 || result3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - result3) / 8)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec3.length; i++) {
							let e = vec3[i];
							let base = result3 + i * 8;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr2 = encodeRes.ptr;
							var len2 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len2, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr2, !0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-blocked-urls\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-blocked-urls",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetBlockedUrls(handle0, result3, len3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-blocked-urls\"][Instruction::Return]", {
							funcName: "[method]tab.set-blocked-urls",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabStopLoading;
		Tab.prototype.stopLoading = function stopLoading() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabStopLoading",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.stop-loading\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.stop-loading",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabStopLoading(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.stop-loading\"][Instruction::Return]", {
							funcName: "[method]tab.stop-loading",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabScreenshot;
		Tab.prototype.screenshot = function screenshot(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabScreenshot",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(89);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { frame: v2_0, width: v2_1, height: v2_2, clip: v2_3, format: v2_4, omitBackground: v2_5 } = arg1;
						var variant4 = v2_3;
						let variant4_0;
						let variant4_1;
						let variant4_2;
						let variant4_3;
						let variant4_4;
						if (variant4 == null) {
							variant4_0 = 0;
							variant4_1 = 0;
							variant4_2 = 0;
							variant4_3 = 0;
							variant4_4 = 0;
						} else {
							var { x: v3_0, y: v3_1, width: v3_2, height: v3_3 } = variant4;
							variant4_0 = 1;
							variant4_1 = +v3_0;
							variant4_2 = +v3_1;
							variant4_3 = +v3_2;
							variant4_4 = +v3_3;
						}
						var variant5 = v2_4;
						let variant5_0;
						let variant5_1;
						switch (variant5.tag) {
							case "png":
								variant5_0 = 0;
								variant5_1 = 0;
								break;
							case "jpeg": {
								let e = variant5.val;
								variant5_0 = 1;
								variant5_1 = toUint8(_jcoStrictNumericContext, e);
								break;
							}
							default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant5.tag)}\` (received \`${variant5}\`) specified for \`ScreenshotFormat\``);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.screenshot\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.screenshot",
							paramCount: 12,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabScreenshot(handle0, toUint64(_jcoStrictNumericContext, v2_0), toUint32(_jcoStrictNumericContext, v2_1), toUint32(_jcoStrictNumericContext, v2_2), variant4_0, variant4_1, variant4_2, variant4_3, variant4_4, variant5_0, variant5_1, +!!v2_5)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant8;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								if (ptr6 < 0 || len6 < 0 || len6 > 268435455 || ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (ptr6 % 1 != 0) throw TypeError(`list pointer [${ptr6}] is not aligned to 1`);
								variant8 = {
									tag: "ok",
									val: new Uint8Array(memory0.buffer.slice(ptr6, ptr6 + len6 * 1))
								};
								break;
							case 1:
								var ptr7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - ptr7) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant8 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr7, len7))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.screenshot\"][Instruction::Return]", {
							funcName: "[method]tab.screenshot",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant8;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabDispatchInput;
		Tab.prototype.dispatchInput = function dispatchInput(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabDispatchInput",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var variant16 = arg1;
						let variant16_0;
						let variant16_1;
						let variant16_2;
						let variant16_3;
						let variant16_4;
						let variant16_5;
						switch (variant16.tag) {
							case "pointer-move":
								var { x: v2_0, y: v2_1, button: v2_2, modifiers: v2_3 } = variant16.val;
								variant16_0 = 0;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v2_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v2_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v2_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v2_3));
								variant16_5 = 0;
								break;
							case "pointer-down":
								var { x: v3_0, y: v3_1, button: v3_2, modifiers: v3_3 } = variant16.val;
								variant16_0 = 1;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v3_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v3_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v3_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v3_3));
								variant16_5 = 0;
								break;
							case "pointer-up":
								var { x: v4_0, y: v4_1, button: v4_2, modifiers: v4_3 } = variant16.val;
								variant16_0 = 2;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v4_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v4_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v4_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v4_3));
								variant16_5 = 0;
								break;
							case "double-click":
								var { x: v5_0, y: v5_1, button: v5_2, modifiers: v5_3 } = variant16.val;
								variant16_0 = 3;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v5_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v5_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v5_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v5_3));
								variant16_5 = 0;
								break;
							case "touch-start":
								var { x: v6_0, y: v6_1, button: v6_2, modifiers: v6_3 } = variant16.val;
								variant16_0 = 4;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v6_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v6_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v6_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v6_3));
								variant16_5 = 0;
								break;
							case "touch-move":
								var { x: v7_0, y: v7_1, button: v7_2, modifiers: v7_3 } = variant16.val;
								variant16_0 = 5;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v7_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v7_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v7_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v7_3));
								variant16_5 = 0;
								break;
							case "touch-end":
								var { x: v8_0, y: v8_1, button: v8_2, modifiers: v8_3 } = variant16.val;
								variant16_0 = 6;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v8_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v8_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v8_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v8_3));
								variant16_5 = 0;
								break;
							case "touch-cancel":
								var { x: v9_0, y: v9_1, button: v9_2, modifiers: v9_3 } = variant16.val;
								variant16_0 = 7;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v9_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v9_1);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v9_2));
								variant16_4 = BigInt(toUint8(_jcoStrictNumericContext, v9_3));
								variant16_5 = 0;
								break;
							case "wheel":
								var { x: v10_0, y: v10_1, deltaX: v10_2, deltaY: v10_3, modifiers: v10_4 } = variant16.val;
								variant16_0 = 8;
								variant16_1 = BigInt(f64ToI64(_jcoBitcast64Context, +v10_0));
								variant16_2 = f64ToI64(_jcoBitcast64Context, +v10_1);
								variant16_3 = f64ToI64(_jcoBitcast64Context, +v10_2);
								variant16_4 = f64ToI64(_jcoBitcast64Context, +v10_3);
								variant16_5 = toUint8(_jcoStrictNumericContext, v10_4);
								break;
							case "key-down":
								var { key: v11_0, modifiers: v11_1 } = variant16.val;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v11_0, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr12 = encodeRes.ptr;
								var len12 = encodeRes.len;
								variant16_0 = 9;
								variant16_1 = BigInt(ptr12);
								variant16_2 = BigInt(len12);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v11_1));
								variant16_4 = 0n;
								variant16_5 = 0;
								break;
							case "key-up":
								var { key: v13_0, modifiers: v13_1 } = variant16.val;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v13_0, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr14 = encodeRes.ptr;
								var len14 = encodeRes.len;
								variant16_0 = 10;
								variant16_1 = BigInt(ptr14);
								variant16_2 = BigInt(len14);
								variant16_3 = BigInt(toUint8(_jcoStrictNumericContext, v13_1));
								variant16_4 = 0n;
								variant16_5 = 0;
								break;
							case "insert-text": {
								let e = variant16.val;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr15 = encodeRes.ptr;
								var len15 = encodeRes.len;
								variant16_0 = 11;
								variant16_1 = BigInt(ptr15);
								variant16_2 = BigInt(len15);
								variant16_3 = 0n;
								variant16_4 = 0n;
								variant16_5 = 0;
								break;
							}
							default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant16.tag)}\` (received \`${variant16}\`) specified for \`InputEvent\``);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.dispatch-input\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.dispatch-input",
							paramCount: 7,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabDispatchInput(handle0, variant16_0, variant16_1, variant16_2, variant16_3, variant16_4, variant16_5)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant18;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant18 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr17 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len17 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr17 > memory0.buffer.byteLength || len17 > Math.floor((memory0.buffer.byteLength - ptr17) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant18 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr17, len17))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.dispatch-input\"][Instruction::Return]", {
							funcName: "[method]tab.dispatch-input",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant18;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetIdentity;
		Tab.prototype.setIdentity = function setIdentity(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetIdentity",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var variant4 = arg1;
						let variant4_0;
						let variant4_1;
						let variant4_2;
						let variant4_3;
						if (variant4 == null) {
							variant4_0 = 0;
							variant4_1 = 0;
							variant4_2 = 0;
							variant4_3 = 0;
						} else {
							var variant3 = variant4;
							let variant3_0;
							let variant3_1;
							let variant3_2;
							switch (variant3.tag) {
								case "tinybrowser":
									variant3_0 = 0;
									variant3_1 = 0;
									variant3_2 = 0;
									break;
								case "chrome":
									variant3_0 = 1;
									variant3_1 = 0;
									variant3_2 = 0;
									break;
								case "custom": {
									let e = variant3.val;
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr2 = encodeRes.ptr;
									var len2 = encodeRes.len;
									variant3_0 = 2;
									variant3_1 = ptr2;
									variant3_2 = len2;
									break;
								}
								default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant3.tag)}\` (received \`${variant3}\`) specified for \`IdentitySpec\``);
							}
							variant4_0 = 1;
							variant4_1 = variant3_0;
							variant4_2 = variant3_1;
							variant4_3 = variant3_2;
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-identity\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-identity",
							paramCount: 5,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetIdentity(handle0, variant4_0, variant4_1, variant4_2, variant4_3)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant6 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant6 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-identity\"][Instruction::Return]", {
							funcName: "[method]tab.set-identity",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant6;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabUserAgent;
		Tab.prototype.userAgent = function userAgent() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabUserAgent",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(44);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.user-agent\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.user-agent",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabUserAgent(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
						if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
						var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.user-agent\"][Instruction::Return]", {
							funcName: "[method]tab.user-agent",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result2]);
						let retCopy = result2;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn1(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetViewport;
		Tab.prototype.setViewport = function setViewport(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetViewport",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-viewport\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-viewport",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetViewport(handle0, toUint32(_jcoStrictNumericContext, arg1), toUint32(_jcoStrictNumericContext, arg2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant3;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant3 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant3 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-viewport\"][Instruction::Return]", {
							funcName: "[method]tab.set-viewport",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant3;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSetDeviceScaleFactor;
		Tab.prototype.setDeviceScaleFactor = function setDeviceScaleFactor(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSetDeviceScaleFactor",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-device-scale-factor\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.set-device-scale-factor",
							paramCount: 2,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSetDeviceScaleFactor(handle0, +arg1)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant3;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant3 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant3 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.set-device-scale-factor\"][Instruction::Return]", {
							funcName: "[method]tab.set-device-scale-factor",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant3;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabDeviceScaleFactor;
		Tab.prototype.deviceScaleFactor = function deviceScaleFactor() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabDeviceScaleFactor",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(94);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.device-scale-factor\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.device-scale-factor",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabDeviceScaleFactor(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.device-scale-factor\"][Instruction::Return]", {
							funcName: "[method]tab.device-scale-factor",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
						return ret;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabRender;
		Tab.prototype.render = function render(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabRender",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(95);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.render\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.render",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabRender(handle0, toUint32(_jcoStrictNumericContext, arg1), toUint32(_jcoStrictNumericContext, arg2))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0);
								if (ptr2 < 0 || len2 < 0 || len2 > 268435455 || ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (ptr2 % 1 != 0) throw TypeError(`list pointer [${ptr2}] is not aligned to 1`);
								var result2 = new Uint8Array(memory0.buffer.slice(ptr2, ptr2 + len2 * 1));
								variant4 = {
									tag: "ok",
									val: {
										width: dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0) >>> 0,
										height: dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 8, !0) >>> 0,
										rgba: result2
									}
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.render\"][Instruction::Return]", {
							funcName: "[method]tab.render",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn19(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabStep;
		Tab.prototype.step = function step() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabStep",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.step\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabStep(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.step\"][Instruction::Return]", {
							funcName: "[method]tab.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabEvents;
		Tab.prototype.events = function events() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabEvents",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(99);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.events\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.events",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabEvents(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant21;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var len19 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0);
								var base19 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								if (base19 < 0 || len19 < 0 || len19 > 6710886 || base19 > memory0.buffer.byteLength || len19 > Math.floor((memory0.buffer.byteLength - base19) / 40)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base19 % 8 != 0) throw TypeError(`list pointer [${base19}] is not aligned to 8`);
								var result19 = [];
								for (let i = 0; i < len19; i++) {
									let base = base19 + i * 40;
									let variant18;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 8, !0)) {
										case 0:
											var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant18 = {
												tag: "navigated",
												val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
											};
											break;
										case 1:
											var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
											var bool4 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 24, !0);
											var bool5 = dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 25, !0);
											variant18 = {
												tag: "navigation-started",
												val: {
													url: result3,
													replace: bool4 == 0 ? !1 : bool4 == 1 || throwInvalidBool(),
													pending: bool5 == 0 ? !1 : bool5 == 1 || throwInvalidBool()
												}
											};
											break;
										case 2: {
											var ptr6 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len6 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr6 > memory0.buffer.byteLength || len6 > Math.floor((memory0.buffer.byteLength - ptr6) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result6 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr6, len6));
											let variant8;
											switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 24, !0)) {
												case 0:
													variant8 = void 0;
													break;
												case 1:
													var ptr7 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
													var len7 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 32, !0) >>> 0;
													if (ptr7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - ptr7) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
													variant8 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr7, len7));
													break;
												default: throw TypeError("invalid variant discriminant for option");
											}
											let enum9;
											switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 36, !0)) {
												case 0:
													enum9 = "push";
													break;
												case 1:
													enum9 = "replace";
													break;
												default: throw TypeError("invalid discriminant specified for HistoryHandling");
											}
											variant18 = {
												tag: "history-updated",
												val: [
													result6,
													variant8,
													enum9
												]
											};
											break;
										}
										case 3:
											variant18 = {
												tag: "history-traversal",
												val: dataView(_jcoDataViewCacheContext, memory0).getInt32(base + 16, !0)
											};
											break;
										case 4:
											var ptr10 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len10 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr10 > memory0.buffer.byteLength || len10 > Math.floor((memory0.buffer.byteLength - ptr10) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant18 = {
												tag: "frame-added",
												val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr10, len10))
											};
											break;
										case 5:
											variant18 = { tag: "frame-removed" };
											break;
										case 6:
											variant18 = { tag: "load" };
											break;
										case 7:
											variant18 = { tag: "document-opened" };
											break;
										case 8:
											variant18 = {
												tag: "timer",
												val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
											};
											break;
										case 9:
											variant18 = {
												tag: "fetch",
												val: clampGuest(dataView(_jcoDataViewCacheContext, memory0).getUint16(base + 16, !0), 0, 65535)
											};
											break;
										case 10:
											variant18 = { tag: "fetch-failed" };
											break;
										case 11:
											variant18 = { tag: "script-failed" };
											break;
										case 12:
											variant18 = { tag: "dom-content-loaded" };
											break;
										case 13:
											variant18 = { tag: "load-stopped" };
											break;
										case 14: {
											let enum11;
											switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 16, !0)) {
												case 0:
													enum11 = "log";
													break;
												case 1:
													enum11 = "debug";
													break;
												case 2:
													enum11 = "info";
													break;
												case 3:
													enum11 = "warning";
													break;
												case 4:
													enum11 = "error";
													break;
												case 5:
													enum11 = "assert";
													break;
												case 6:
													enum11 = "trace";
													break;
												case 7:
													enum11 = "dir";
													break;
												case 8:
													enum11 = "dir-xml";
													break;
												case 9:
													enum11 = "table";
													break;
												case 10:
													enum11 = "start-group";
													break;
												case 11:
													enum11 = "start-group-collapsed";
													break;
												case 12:
													enum11 = "end-group";
													break;
												case 13:
													enum11 = "clear";
													break;
												case 14:
													enum11 = "count";
													break;
												case 15:
													enum11 = "time-log";
													break;
												case 16:
													enum11 = "time-end";
													break;
												default: throw TypeError("invalid discriminant specified for ConsoleLevel");
											}
											var ptr12 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											var len12 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
											if (ptr12 > memory0.buffer.byteLength || len12 > Math.floor((memory0.buffer.byteLength - ptr12) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result12 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr12, len12));
											variant18 = {
												tag: "console",
												val: [enum11, result12]
											};
											break;
										}
										case 15:
											var ptr13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - ptr13) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result13 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr13, len13));
											var ptr14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
											var len14 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
											if (ptr14 > memory0.buffer.byteLength || len14 > Math.floor((memory0.buffer.byteLength - ptr14) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant18 = {
												tag: "exception-thrown",
												val: {
													text: result13,
													filename: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr14, len14)),
													line: dataView(_jcoDataViewCacheContext, memory0).getInt32(base + 32, !0) >>> 0,
													column: dataView(_jcoDataViewCacheContext, memory0).getInt32(base + 36, !0) >>> 0
												}
											};
											break;
										case 16:
											var ptr15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len15 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr15 > memory0.buffer.byteLength || len15 > Math.floor((memory0.buffer.byteLength - ptr15) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result15 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr15, len15));
											var ptr16 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
											var len16 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 28, !0) >>> 0;
											if (ptr16 > memory0.buffer.byteLength || len16 > Math.floor((memory0.buffer.byteLength - ptr16) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant18 = {
												tag: "binding",
												val: [result15, _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr16, len16))]
											};
											break;
										case 17:
											variant18 = {
												tag: "window-opened",
												val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 16, !0)))
											};
											break;
										case 18:
											var ptr17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											var len17 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
											if (ptr17 > memory0.buffer.byteLength || len17 > Math.floor((memory0.buffer.byteLength - ptr17) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant18 = {
												tag: "navigation-failed",
												val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr17, len17))
											};
											break;
										default: throw TypeError("invalid variant discriminant for Event");
									}
									result19.push({
										frame: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 0, !0))),
										event: variant18
									});
								}
								variant21 = {
									tag: "ok",
									val: result19
								};
								break;
							case 1:
								var ptr20 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len20 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr20 > memory0.buffer.byteLength || len20 > Math.floor((memory0.buffer.byteLength - ptr20) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant21 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr20, len20))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.events\"][Instruction::Return]", {
							funcName: "[method]tab.events",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant21;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn20(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabTitle;
		Tab.prototype.title = function title() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabTitle",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.title\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.title",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabTitle(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.title\"][Instruction::Return]", {
							funcName: "[method]tab.title",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabText;
		Tab.prototype.text = function text() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabText",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(62);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.text\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.text",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabText(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "ok",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2))
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.text\"][Instruction::Return]", {
							funcName: "[method]tab.text",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn7(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabSessionStorage;
		Tab.prototype.sessionStorage = function sessionStorage(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabSessionStorage",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(53);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.session-storage\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.session-storage",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabSessionStorage(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base5 < 0 || len5 < 0 || len5 > 16777215 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base5 % 4 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 4`);
						var result5 = [];
						for (let i = 0; i < len5; i++) {
							let base = base5 + i * 16;
							var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
							var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
							var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
							if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
							result5.push({
								key: result3,
								value: result4
							});
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.session-storage\"][Instruction::Return]", {
							funcName: "[method]tab.session-storage",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result5]);
						let retCopy = result5;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn4(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabClearSessionStorage;
		Tab.prototype.clearSessionStorage = function clearSessionStorage(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabClearSessionStorage",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.clear-session-storage\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.clear-session-storage",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabClearSessionStorage(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.clear-session-storage\"][Instruction::Return]", {
							funcName: "[method]tab.clear-session-storage",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabExportTabState;
		Tab.prototype.exportTabState = function exportTabState() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabExportTabState",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(100);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.export-tab-state\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.export-tab-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabExportTabState(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant14;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
								var len7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0);
								var base7 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (base7 < 0 || len7 < 0 || len7 > 13421772 || base7 > memory0.buffer.byteLength || len7 > Math.floor((memory0.buffer.byteLength - base7) / 20)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base7 % 4 != 0) throw TypeError(`list pointer [${base7}] is not aligned to 4`);
								var result7 = [];
								for (let i = 0; i < len7; i++) {
									let base = base7 + i * 20;
									let variant6;
									switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 0, !0)) {
										case 0:
											var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
											var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
											if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant6 = {
												tag: "remote",
												val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
											};
											break;
										case 1:
											var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
											var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
											if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											var result4 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4));
											var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
											var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
											if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
											variant6 = {
												tag: "local",
												val: [result4, _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5))]
											};
											break;
										default: throw TypeError("invalid variant discriminant for HistoryEntry");
									}
									result7.push(variant6);
								}
								var len12 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 28, !0);
								var base12 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 24, !0) >>> 0;
								if (base12 < 0 || len12 < 0 || len12 > 16777215 || base12 > memory0.buffer.byteLength || len12 > Math.floor((memory0.buffer.byteLength - base12) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								if (base12 % 4 != 0) throw TypeError(`list pointer [${base12}] is not aligned to 4`);
								var result12 = [];
								for (let i = 0; i < len12; i++) {
									let base = base12 + i * 16;
									var ptr8 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
									var len8 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
									if (ptr8 > memory0.buffer.byteLength || len8 > Math.floor((memory0.buffer.byteLength - ptr8) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result8 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr8, len8));
									var len11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0);
									var base11 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
									if (base11 < 0 || len11 < 0 || len11 > 16777215 || base11 > memory0.buffer.byteLength || len11 > Math.floor((memory0.buffer.byteLength - base11) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
									if (base11 % 4 != 0) throw TypeError(`list pointer [${base11}] is not aligned to 4`);
									var result11 = [];
									for (let i = 0; i < len11; i++) {
										let base = base11 + i * 16;
										var ptr9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
										var len9 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
										if (ptr9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - ptr9) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										var result9 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr9, len9));
										var ptr10 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 8, !0) >>> 0;
										var len10 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 12, !0) >>> 0;
										if (ptr10 > memory0.buffer.byteLength || len10 > Math.floor((memory0.buffer.byteLength - ptr10) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
										var result10 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr10, len10));
										result11.push({
											key: result9,
											value: result10
										});
									}
									result12.push({
										origin: result8,
										entries: result11
									});
								}
								variant14 = {
									tag: "ok",
									val: {
										url: result2,
										history: result7,
										historyIndex: dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 20, !0) >>> 0,
										sessionStorage: result12
									}
								};
								break;
							case 1:
								var ptr13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len13 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr13 > memory0.buffer.byteLength || len13 > Math.floor((memory0.buffer.byteLength - ptr13) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant14 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr13, len13))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.export-tab-state\"][Instruction::Return]", {
							funcName: "[method]tab.export-tab-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant14;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn21(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabImportTabState;
		Tab.prototype.importTabState = function importTabState(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabImportTabState",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						var { url: v2_0, history: v2_1, historyIndex: v2_2, sessionStorage: v2_3 } = arg1;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v2_0, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr3 = encodeRes.ptr;
						var len3 = encodeRes.len;
						var vec9 = v2_1;
						var len9 = vec9.length;
						var result9 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len9 * 20);
						result9 >>>= 0;
						if (result9 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - result9) / 20)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result9 < 0 || len9 < 0 || len9 > 13421772 || result9 > memory0.buffer.byteLength || len9 > Math.floor((memory0.buffer.byteLength - result9) / 20)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec9.length; i++) {
							let e = vec9[i];
							let base = result9 + i * 20;
							var variant8 = e;
							switch (variant8.tag) {
								case "remote": {
									let e = variant8.val;
									dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 0, 0, !0);
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, e, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr4 = encodeRes.ptr;
									var len4 = encodeRes.len;
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, len4, !0);
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, ptr4, !0);
									break;
								}
								case "local": {
									let e = variant8.val;
									dataView(_jcoDataViewCacheContext, memory0).setInt8(base + 0, 1, !0);
									var [tuple5_0, tuple5_1] = e;
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, tuple5_0, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr6 = encodeRes.ptr;
									var len6 = encodeRes.len;
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, len6, !0);
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, ptr6, !0);
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, tuple5_1, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr7 = encodeRes.ptr;
									var len7 = encodeRes.len;
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 16, len7, !0);
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, ptr7, !0);
									break;
								}
								default: throw TypeError(`invalid variant tag value \`${JSON.stringify(variant8.tag)}\` (received \`${variant8}\`) specified for \`HistoryEntry\``);
							}
						}
						var vec16 = v2_3;
						var len16 = vec16.length;
						var result16 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 4, len16 * 16);
						result16 >>>= 0;
						if (result16 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (result16 > memory0.buffer.byteLength || len16 > Math.floor((memory0.buffer.byteLength - result16) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						if (result16 < 0 || len16 < 0 || len16 > 16777215 || result16 > memory0.buffer.byteLength || len16 > Math.floor((memory0.buffer.byteLength - result16) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						for (let i = 0; i < vec16.length; i++) {
							let e = vec16[i];
							let base = result16 + i * 16;
							var { origin: v10_0, entries: v10_1 } = e;
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v10_0, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr11 = encodeRes.ptr;
							var len11 = encodeRes.len;
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len11, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr11, !0);
							var vec15 = v10_1;
							var len15 = vec15.length;
							var result15 = ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							})(0, 0, 4, len15 * 16);
							result15 >>>= 0;
							if (result15 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
							if (result15 > memory0.buffer.byteLength || len15 > Math.floor((memory0.buffer.byteLength - result15) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
							if (result15 < 0 || len15 < 0 || len15 > 16777215 || result15 > memory0.buffer.byteLength || len15 > Math.floor((memory0.buffer.byteLength - result15) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
							for (let i = 0; i < vec15.length; i++) {
								let e = vec15[i];
								let base = result15 + i * 16;
								var { key: v12_0, value: v12_1 } = e;
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v12_0, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr13 = encodeRes.ptr;
								var len13 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len13, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr13, !0);
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v12_1, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr14 = encodeRes.ptr;
								var len14 = encodeRes.len;
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len14, !0);
								dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr14, !0);
							}
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len15, !0);
							dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, result15, !0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.import-tab-state\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.import-tab-state",
							paramCount: 8,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabImportTabState(handle0, ptr3, len3, result9, len9, toUint32(_jcoStrictNumericContext, v2_2), result16, len16)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant18;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant18 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr17 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len17 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr17 > memory0.buffer.byteLength || len17 > Math.floor((memory0.buffer.byteLength - ptr17) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant18 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr17, len17))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.import-tab-state\"][Instruction::Return]", {
							funcName: "[method]tab.import-tab-state",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant18;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabWindowId;
		Tab.prototype.windowId = function windowId() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabWindowId",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.window-id\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.window-id",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabWindowId(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.window-id\"][Instruction::Return]", {
							funcName: "[method]tab.window-id",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabWindowOpener;
		Tab.prototype.windowOpener = function windowOpener() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabWindowOpener",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.window-opener\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.window-opener",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabWindowOpener(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.window-opener\"][Instruction::Return]", {
							funcName: "[method]tab.window-opener",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodTabIsClosed;
		Tab.prototype.isClosed = function isClosed() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodTabIsClosed",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof Tab)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable7[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"Tab\" resource.");
						var handle0 = handleTable7[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.is-closed\"][Instruction::CallWasm] enter", {
							funcName: "[method]tab.is-closed",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodTabIsClosed(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool2 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]tab.is-closed\"][Instruction::Return]", {
							funcName: "[method]tab.is-closed",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()]);
						task.exit();
						return bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090ConstructorCdpSession;
		class CdpSession {
			constructor(arg0) {
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
				let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: 0,
					isAsync: !1,
					isManualAsync: !1,
					preserveFutureResult: !1,
					entryFnName: "engine090ConstructorCdpSession",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "throw-result-err",
					callingWasmExport: !0
				});
				task.setCalleeIsAsync(!1);
				task.setFuncTypeIsAsync(!1);
				task.setReturnResultTypeIdx(102);
				task.enterSync();
				CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
				task.setReturnMemoryIdx(0);
				task.setReturnMemory(memory0);
				return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					taskID: task.id(),
					threadID,
					componentIdx: task.componentIdx(),
					fn: () => {
						try {
							var variant0 = arg0;
							let variant0_0;
							let variant0_1;
							if (variant0 == null) {
								variant0_0 = 0;
								variant0_1 = 0n;
							} else {
								let e = variant0;
								variant0_0 = 1;
								variant0_1 = toUint64(_jcoStrictNumericContext, e);
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]cdp-session\"][Instruction::CallWasm] enter", {
								funcName: "[constructor]cdp-session",
								paramCount: 2,
								async: !1,
								postReturn: !0
							});
							let ret;
							try {
								ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
									taskID: task.id(),
									threadID,
									componentIdx: task.componentIdx(),
									fn: () => engine090ConstructorCdpSession(variant0_0, variant0_1)
								});
							} catch (err) {
								_debugLog("[Instruction::CallWasm] error during sync call", {
									taskID: task.id(),
									err
								});
								getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
								task.setErrored(err);
								task.reject(err);
								task.exit();
								throw err;
							}
							task.endFirstSlice();
							let variant4;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
								case 0:
									var handle2 = dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0);
									var rsc1 = new.target === CdpSession ? this : Object.create(CdpSession.prototype);
									Object.defineProperty(rsc1, symbolRscHandle, {
										writable: !0,
										value: handle2
									});
									finalizationRegistry8.register(rsc1, handle2, rsc1);
									Object.defineProperty(rsc1, symbolDispose, {
										writable: !0,
										value: function() {
											finalizationRegistry8.unregister(rsc1);
											let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable8, handle2);
											rsc1[symbolDispose] = emptyFunc;
											rsc1[symbolRscHandle] = void 0;
											STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
												componentIdx: 0,
												dtor: exports0[24],
												rep: handleEntry.rep
											});
										}
									});
									variant4 = {
										tag: "ok",
										val: rsc1
									};
									break;
								case 1:
									var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
									var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
									if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant4 = {
										tag: "err",
										val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
									};
									break;
								default: throw TypeError("invalid variant discriminant for expected");
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]cdp-session\"][Instruction::Return]", {
								funcName: "[constructor]cdp-session",
								paramCount: 1,
								async: !1,
								postReturn: !0
							});
							let retCopy = variant4;
							task.resolve([retCopy]);
							let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							cstate.mayLeave = !1;
							try {
								postReturn0(ret);
							} catch (err) {
								err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
								task.reject(err);
								throw err;
							}
							cstate.mayLeave = !0;
							task.exit();
							if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
							return retCopy.val;
						} catch (err) {
							if (!task.isResolvedState()) {
								task.setErrored(err);
								task.reject(err);
							}
							task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
							throw err;
						}
					}
				});
			}
		}
		let engine090MethodCdpSessionHandleMessage;
		CdpSession.prototype.handleMessage = function handleMessage(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodCdpSessionHandleMessage",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof CdpSession)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable8[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle0 = handleTable8[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.handle-message\"][Instruction::CallWasm] enter", {
							funcName: "[method]cdp-session.handle-message",
							paramCount: 3,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodCdpSessionHandleMessage(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant4 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.handle-message\"][Instruction::Return]", {
							funcName: "[method]cdp-session.handle-message",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodCdpSessionTakeOutbound;
		CdpSession.prototype.takeOutbound = function takeOutbound() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodCdpSessionTakeOutbound",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(105);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof CdpSession)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable8[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle0 = handleTable8[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.take-outbound\"][Instruction::CallWasm] enter", {
							funcName: "[method]cdp-session.take-outbound",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodCdpSessionTakeOutbound(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base3 < 0 || len3 < 0 || len3 > 33554431 || base3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - base3) / 8)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base3 % 4 != 0) throw TypeError(`list pointer [${base3}] is not aligned to 4`);
						var result3 = [];
						for (let i = 0; i < len3; i++) {
							let base = base3 + i * 8;
							var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 0, !0) >>> 0;
							var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 4, !0) >>> 0;
							if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
							var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
							result3.push(result2);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.take-outbound\"][Instruction::Return]", {
							funcName: "[method]cdp-session.take-outbound",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result3]);
						let retCopy = result3;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn22(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodCdpSessionNextDeadline;
		CdpSession.prototype.nextDeadline = function nextDeadline() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodCdpSessionNextDeadline",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof CdpSession)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable8[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle0 = handleTable8[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.next-deadline\"][Instruction::CallWasm] enter", {
							funcName: "[method]cdp-session.next-deadline",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodCdpSessionNextDeadline(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.next-deadline\"][Instruction::Return]", {
							funcName: "[method]cdp-session.next-deadline",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodCdpSessionStep;
		CdpSession.prototype.step = function step() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodCdpSessionStep",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof CdpSession)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable8[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"CdpSession\" resource.");
						var handle0 = handleTable8[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.step\"][Instruction::CallWasm] enter", {
							funcName: "[method]cdp-session.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodCdpSessionStep(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]cdp-session.step\"][Instruction::Return]", {
							funcName: "[method]cdp-session.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090ConstructorWebdriverCore;
		class WebdriverCore {
			constructor(arg0) {
				getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
				let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: 0,
					isAsync: !1,
					isManualAsync: !1,
					preserveFutureResult: !1,
					entryFnName: "engine090ConstructorWebdriverCore",
					getCallbackFn: () => null,
					callbackFnName: null,
					errHandling: "throw-result-err",
					callingWasmExport: !0
				});
				task.setCalleeIsAsync(!1);
				task.setFuncTypeIsAsync(!1);
				task.setReturnResultTypeIdx(107);
				task.enterSync();
				CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
				task.setReturnMemoryIdx(0);
				task.setReturnMemory(memory0);
				return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					taskID: task.id(),
					threadID,
					componentIdx: task.componentIdx(),
					fn: () => {
						try {
							var variant1 = arg0;
							let variant1_0;
							let variant1_1;
							let variant1_2;
							if (variant1 == null) {
								variant1_0 = 0;
								variant1_1 = 0;
								variant1_2 = 0;
							} else {
								var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, variant1, ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								}), memory0);
								var ptr0 = encodeRes.ptr;
								var len0 = encodeRes.len;
								variant1_0 = 1;
								variant1_1 = ptr0;
								variant1_2 = len0;
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]webdriver-core\"][Instruction::CallWasm] enter", {
								funcName: "[constructor]webdriver-core",
								paramCount: 3,
								async: !1,
								postReturn: !0
							});
							let ret;
							try {
								ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
									taskID: task.id(),
									threadID,
									componentIdx: task.componentIdx(),
									fn: () => engine090ConstructorWebdriverCore(variant1_0, variant1_1, variant1_2)
								});
							} catch (err) {
								_debugLog("[Instruction::CallWasm] error during sync call", {
									taskID: task.id(),
									err
								});
								getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
								task.setErrored(err);
								task.reject(err);
								task.exit();
								throw err;
							}
							task.endFirstSlice();
							let variant5;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
								case 0:
									var handle3 = dataView(_jcoDataViewCacheContext, memory0).getInt32((ret >>> 0) + 4, !0);
									var rsc2 = new.target === WebdriverCore ? this : Object.create(WebdriverCore.prototype);
									Object.defineProperty(rsc2, symbolRscHandle, {
										writable: !0,
										value: handle3
									});
									finalizationRegistry10.register(rsc2, handle3, rsc2);
									Object.defineProperty(rsc2, symbolDispose, {
										writable: !0,
										value: function() {
											finalizationRegistry10.unregister(rsc2);
											let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable10, handle3);
											rsc2[symbolDispose] = emptyFunc;
											rsc2[symbolRscHandle] = void 0;
											STORE_TRAP.stopped || callResourceDestructor(_jcoResourceDestructorContext, {
												componentIdx: 0,
												dtor: exports0[27],
												rep: handleEntry.rep
											});
										}
									});
									variant5 = {
										tag: "ok",
										val: rsc2
									};
									break;
								case 1:
									var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
									var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
									if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									variant5 = {
										tag: "err",
										val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
									};
									break;
								default: throw TypeError("invalid variant discriminant for expected");
							}
							_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[constructor]webdriver-core\"][Instruction::Return]", {
								funcName: "[constructor]webdriver-core",
								paramCount: 1,
								async: !1,
								postReturn: !0
							});
							let retCopy = variant5;
							task.resolve([retCopy]);
							let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							cstate.mayLeave = !1;
							try {
								postReturn0(ret);
							} catch (err) {
								err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
								task.reject(err);
								throw err;
							}
							cstate.mayLeave = !0;
							task.exit();
							if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
							return retCopy.val;
						} catch (err) {
							if (!task.isResolvedState()) {
								task.setErrored(err);
								task.reject(err);
							}
							task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
							throw err;
						}
					}
				});
			}
		}
		let engine090MethodWebdriverCoreHandleClassic;
		WebdriverCore.prototype.handleClassic = function handleClassic(arg1, arg2, arg3) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreHandleClassic",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(109);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr3 = encodeRes.ptr;
						var len3 = encodeRes.len;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg3, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr4 = encodeRes.ptr;
						var len4 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.handle-classic\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.handle-classic",
							paramCount: 7,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreHandleClassic(handle0, ptr2, len2, ptr3, len3, ptr4, len4)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant6;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								var ptr5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 16, !0) >>> 0;
								if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								var result5 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr5, len5));
								variant6 = {
									tag: "immediate",
									val: {
										status: clampGuest(dataView(_jcoDataViewCacheContext, memory0).getUint16((ret >>> 0) + 8, !0), 0, 65535),
										body: result5
									}
								};
								break;
							case 1:
								variant6 = {
									tag: "pending",
									val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)))
								};
								break;
							default: throw TypeError("invalid variant discriminant for WebdriverClassicResult");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.handle-classic\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.handle-classic",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([variant6]);
						let retCopy = variant6;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn23(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreHasSession;
		WebdriverCore.prototype.hasSession = function hasSession(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreHasSession",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg1, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.has-session\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.has-session",
							paramCount: 3,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreHasSession(handle0, ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool3 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.has-session\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.has-session",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool3 == 0 ? !1 : bool3 == 1 || throwInvalidBool()]);
						task.exit();
						return bool3 == 0 ? !1 : bool3 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreOpenBidi;
		WebdriverCore.prototype.openBidi = function openBidi(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreOpenBidi",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(70);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						var variant3 = arg1;
						let variant3_0;
						let variant3_1;
						let variant3_2;
						if (variant3 == null) {
							variant3_0 = 0;
							variant3_1 = 0;
							variant3_2 = 0;
						} else {
							var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, variant3, ((...args) => {
								let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
								let previousMayLeave = state.mayLeave;
								let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
								let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
								let previousStorage = thread?.storage;
								thread && (thread.storage = [0, 0]);
								state.mayLeave = !1;
								let restore = () => {
									state.mayLeave = previousMayLeave;
									thread && (thread.storage = previousStorage);
								};
								let result;
								try {
									result = realloc0(...args);
								} catch (err) {
									restore();
									throw err;
								}
								if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
								restore();
								return result;
							}), memory0);
							var ptr2 = encodeRes.ptr;
							var len2 = encodeRes.len;
							variant3_0 = 1;
							variant3_1 = ptr2;
							variant3_2 = len2;
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.open-bidi\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.open-bidi",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreOpenBidi(handle0, variant3_0, variant3_1, variant3_2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant5;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant5 = {
									tag: "ok",
									val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)))
								};
								break;
							case 1:
								var ptr4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								var len4 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 12, !0) >>> 0;
								if (ptr4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - ptr4) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant5 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr4, len4))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.open-bidi\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.open-bidi",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant5;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn10(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreCloseBidi;
		WebdriverCore.prototype.closeBidi = function closeBidi(arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreCloseBidi",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(3);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.close-bidi\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.close-bidi",
							paramCount: 2,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							_withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreCloseBidi(handle0, toUint64(_jcoStrictNumericContext, arg1))
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.close-bidi\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.close-bidi",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret]);
						task.exit();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreHandleBidi;
		WebdriverCore.prototype.handleBidi = function handleBidi(arg1, arg2) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreHandleBidi",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "throw-result-err",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(50);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg2, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr2 = encodeRes.ptr;
						var len2 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.handle-bidi\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.handle-bidi",
							paramCount: 4,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreHandleBidi(handle0, toUint64(_jcoStrictNumericContext, arg1), ptr2, len2)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant4;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant4 = {
									tag: "ok",
									val: void 0
								};
								break;
							case 1:
								var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
								var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 8, !0) >>> 0;
								if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
								variant4 = {
									tag: "err",
									val: _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3))
								};
								break;
							default: throw TypeError("invalid variant discriminant for expected");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.handle-bidi\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.handle-bidi",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let retCopy = variant4;
						task.resolve([retCopy]);
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn0(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						if (typeof retCopy == "object" && retCopy.tag === "err") throw new ComponentError(retCopy.val);
						return retCopy.val;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreTakeOutbound;
		WebdriverCore.prototype.takeOutbound = function takeOutbound() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreTakeOutbound",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(117);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.take-outbound\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.take-outbound",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreTakeOutbound(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var len5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0);
						var base5 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						if (base5 < 0 || len5 < 0 || len5 > 8388607 || base5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - base5) / 32)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
						if (base5 % 8 != 0) throw TypeError(`list pointer [${base5}] is not aligned to 8`);
						var result5 = [];
						for (let i = 0; i < len5; i++) {
							let base = base5 + i * 32;
							let variant4;
							switch (dataView(_jcoDataViewCacheContext, memory0).getUint8(base + 0, !0)) {
								case 0:
									var ptr2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
									var len2 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 24, !0) >>> 0;
									if (ptr2 > memory0.buffer.byteLength || len2 > Math.floor((memory0.buffer.byteLength - ptr2) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result2 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr2, len2));
									variant4 = {
										tag: "http",
										val: [
											BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))),
											clampGuest(dataView(_jcoDataViewCacheContext, memory0).getUint16(base + 16, !0), 0, 65535),
											result2
										]
									};
									break;
								case 1:
									var ptr3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 16, !0) >>> 0;
									var len3 = dataView(_jcoDataViewCacheContext, memory0).getUint32(base + 20, !0) >>> 0;
									if (ptr3 > memory0.buffer.byteLength || len3 > Math.floor((memory0.buffer.byteLength - ptr3) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
									var result3 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr3, len3));
									variant4 = {
										tag: "bidi",
										val: [BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0))), result3]
									};
									break;
								case 2:
									variant4 = {
										tag: "bidi-close",
										val: BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64(base + 8, !0)))
									};
									break;
								default: throw TypeError("invalid variant discriminant for WebdriverOutbound");
							}
							result5.push(variant4);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.take-outbound\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.take-outbound",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result5]);
						let retCopy = result5;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn24(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreShutdownRequested;
		WebdriverCore.prototype.shutdownRequested = function shutdownRequested() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreShutdownRequested",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.shutdown-requested\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.shutdown-requested",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreShutdownRequested(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool2 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.shutdown-requested\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.shutdown-requested",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool()]);
						task.exit();
						return bool2 == 0 ? !1 : bool2 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreNextDeadline;
		WebdriverCore.prototype.nextDeadline = function nextDeadline() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreNextDeadline",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.next-deadline\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.next-deadline",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreNextDeadline(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.next-deadline\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.next-deadline",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090MethodWebdriverCoreStep;
		WebdriverCore.prototype.step = function step() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090MethodWebdriverCoreStep",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						if (!(this instanceof WebdriverCore)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle1 = this[symbolRscHandle];
						if (!handle1 || !(handleTable10[(handle1 << 1) + 1] >= T_OWN)) throw TypeError("Resource error: Not a valid \"WebdriverCore\" resource.");
						var handle0 = handleTable10[(handle1 << 1) + 1] - T_OWN;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.step\"][Instruction::CallWasm] enter", {
							funcName: "[method]webdriver-core.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090MethodWebdriverCoreStep(handle0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant2;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant2 = void 0;
								break;
							case 1:
								variant2 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"[method]webdriver-core.step\"][Instruction::Return]", {
							funcName: "[method]webdriver-core.step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant2]);
						task.exit();
						return variant2;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		};
		let engine090RegisterFont;
		function registerFont(arg0) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090RegisterFont",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(118);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						var val0 = arg0;
						var len0 = Array.isArray(val0) ? val0.length : val0.byteLength;
						var ptr0 = ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						})(0, 0, 1, len0 * 1);
						ptr0 >>>= 0;
						if (ptr0 % 1 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
						if (ptr0 > memory0.buffer.byteLength || len0 > Math.floor((memory0.buffer.byteLength - ptr0) / 1)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
						let valData0;
						let valLenBytes0 = len0 * 1;
						if (Array.isArray(val0)) {
							let offset = 0;
							let dv0 = new DataView(memory0.buffer);
							for (let v of val0) {
								_requireValidNumericPrimitive.bind(null, "u8")(v);
								dv0.setUint8(ptr0 + offset, v, !0);
								offset += 1;
							}
						} else {
							valData0 = new Uint8Array(val0.buffer || val0, val0.byteOffset, valLenBytes0);
							new Uint8Array(memory0.buffer, ptr0, valLenBytes0).set(valData0);
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"register-font\"][Instruction::CallWasm] enter", {
							funcName: "register-font",
							paramCount: 2,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090RegisterFont(ptr0, len0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"register-font\"][Instruction::Return]", {
							funcName: "register-font",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([ret >>> 0]);
						task.exit();
						return ret >>> 0;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let engine090Step;
		function step() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090Step",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(96);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"step\"][Instruction::CallWasm] enter", {
							funcName: "step",
							paramCount: 0,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090Step()
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						let variant0;
						switch (dataView(_jcoDataViewCacheContext, memory0).getUint8((ret >>> 0) + 0, !0)) {
							case 0:
								variant0 = void 0;
								break;
							case 1:
								variant0 = BigInt.asUintN(64, BigInt(dataView(_jcoDataViewCacheContext, memory0).getBigInt64((ret >>> 0) + 8, !0)));
								break;
							default: throw TypeError("invalid variant discriminant for option");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"step\"][Instruction::Return]", {
							funcName: "step",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([variant0]);
						task.exit();
						return variant0;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let engine090CdpVersion;
		function cdpVersion(arg0) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090CdpVersion",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(44);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg0, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr0 = encodeRes.ptr;
						var len0 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-version\"][Instruction::CallWasm] enter", {
							funcName: "cdp-version",
							paramCount: 2,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090CdpVersion(ptr0, len0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr1 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len1 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
						if (ptr1 > memory0.buffer.byteLength || len1 > Math.floor((memory0.buffer.byteLength - ptr1) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
						var result1 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr1, len1));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-version\"][Instruction::Return]", {
							funcName: "cdp-version",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result1]);
						let retCopy = result1;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn1(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let engine090CdpList;
		function cdpList(arg0) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090CdpList",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(44);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, arg0, ((...args) => {
							let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
							let previousMayLeave = state.mayLeave;
							let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
							let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
							let previousStorage = thread?.storage;
							thread && (thread.storage = [0, 0]);
							state.mayLeave = !1;
							let restore = () => {
								state.mayLeave = previousMayLeave;
								thread && (thread.storage = previousStorage);
							};
							let result;
							try {
								result = realloc0(...args);
							} catch (err) {
								restore();
								throw err;
							}
							if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
							restore();
							return result;
						}), memory0);
						var ptr0 = encodeRes.ptr;
						var len0 = encodeRes.len;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-list\"][Instruction::CallWasm] enter", {
							funcName: "cdp-list",
							paramCount: 2,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090CdpList(ptr0, len0)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr1 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len1 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
						if (ptr1 > memory0.buffer.byteLength || len1 > Math.floor((memory0.buffer.byteLength - ptr1) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
						var result1 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr1, len1));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-list\"][Instruction::Return]", {
							funcName: "cdp-list",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result1]);
						let retCopy = result1;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn1(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let engine090CdpProtocol;
		function cdpProtocol() {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090CdpProtocol",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(44);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-protocol\"][Instruction::CallWasm] enter", {
							funcName: "cdp-protocol",
							paramCount: 0,
							async: !1,
							postReturn: !0
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090CdpProtocol()
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var ptr0 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 0, !0) >>> 0;
						var len0 = dataView(_jcoDataViewCacheContext, memory0).getUint32((ret >>> 0) + 4, !0) >>> 0;
						if (ptr0 > memory0.buffer.byteLength || len0 > Math.floor((memory0.buffer.byteLength - ptr0) / 1)) throw new WebAssemblyRuntimeError("string pointer/length out of bounds of memory");
						var result0 = _decodeUtf8(WebAssemblyRuntimeError, TEXT_DECODER_UTF8, new Uint8Array(memory0.buffer, ptr0, len0));
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"cdp-protocol\"][Instruction::Return]", {
							funcName: "cdp-protocol",
							paramCount: 1,
							async: !1,
							postReturn: !0
						});
						task.resolve([result0]);
						let retCopy = result0;
						let cstate = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
						cstate.mayLeave = !1;
						try {
							postReturn1(ret);
						} catch (err) {
							err = _postReturnTrap(_jcoComponentPostReturnTrapContext, 0, err);
							task.reject(err);
							throw err;
						}
						cstate.mayLeave = !0;
						task.exit();
						return retCopy;
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let engine090CompleteFetch;
		function completeFetch(arg0, arg1) {
			getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).throwIfTrapped();
			let { task, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
				componentIdx: 0,
				isAsync: !1,
				isManualAsync: !1,
				preserveFutureResult: !1,
				entryFnName: "engine090CompleteFetch",
				getCallbackFn: () => null,
				callbackFnName: null,
				errHandling: "none",
				callingWasmExport: !0
			});
			task.setCalleeIsAsync(!1);
			task.setFuncTypeIsAsync(!1);
			task.setReturnResultTypeIdx(1);
			task.enterSync();
			CURRENT_TASK_MAY_BLOCK.value = +!!task.mayBlock();
			task.setReturnMemoryIdx(0);
			task.setReturnMemory(memory0);
			return _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				taskID: task.id(),
				threadID,
				componentIdx: task.componentIdx(),
				fn: () => {
					try {
						var variant7 = arg1;
						let variant7_0;
						let variant7_1;
						let variant7_2;
						let variant7_3;
						let variant7_4;
						let variant7_5;
						let variant7_6;
						switch (variant7.tag) {
							case "ok": {
								var { status: v0_0, http2: v0_1, headers: v0_2, body: v0_3 } = variant7.val;
								var vec4 = v0_2;
								var len4 = vec4.length;
								var result4 = ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								})(0, 0, 4, len4 * 16);
								result4 >>>= 0;
								if (result4 % 4 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
								if (result4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - result4) / 16)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
								if (result4 < 0 || len4 < 0 || len4 > 16777215 || result4 > memory0.buffer.byteLength || len4 > Math.floor((memory0.buffer.byteLength - result4) / 16)) throw new WebAssemblyRuntimeError("wasm trap: out of bounds memory access");
								for (let i = 0; i < vec4.length; i++) {
									let e = vec4[i];
									let base = result4 + i * 16;
									var { name: v1_0, value: v1_1 } = e;
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v1_0, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr2 = encodeRes.ptr;
									var len2 = encodeRes.len;
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 4, len2, !0);
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 0, ptr2, !0);
									var encodeRes = _utf8AllocateAndEncode(TEXT_ENCODER_UTF8, v1_1, ((...args) => {
										let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
										let previousMayLeave = state.mayLeave;
										let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
										let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
										let previousStorage = thread?.storage;
										thread && (thread.storage = [0, 0]);
										state.mayLeave = !1;
										let restore = () => {
											state.mayLeave = previousMayLeave;
											thread && (thread.storage = previousStorage);
										};
										let result;
										try {
											result = realloc0(...args);
										} catch (err) {
											restore();
											throw err;
										}
										if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
										restore();
										return result;
									}), memory0);
									var ptr3 = encodeRes.ptr;
									var len3 = encodeRes.len;
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 12, len3, !0);
									dataView(_jcoDataViewCacheContext, memory0).setUint32(base + 8, ptr3, !0);
								}
								var val5 = v0_3;
								var len5 = Array.isArray(val5) ? val5.length : val5.byteLength;
								var ptr5 = ((...args) => {
									let state = getOrCreateAsyncState(_jcoComponentStateLookupContext, 0);
									let previousMayLeave = state.mayLeave;
									let meta = _getGlobalCurrentThreadMeta(CURRENT_TASK_META, 0);
									let thread = meta && getCurrentThread(_jcoThreadLookupContext, meta.componentIdx, meta.threadID, meta.taskID)?.thread;
									let previousStorage = thread?.storage;
									thread && (thread.storage = [0, 0]);
									state.mayLeave = !1;
									let restore = () => {
										state.mayLeave = previousMayLeave;
										thread && (thread.storage = previousStorage);
									};
									let result;
									try {
										result = realloc0(...args);
									} catch (err) {
										restore();
										throw err;
									}
									if (result && typeof result.then == "function") return Promise.resolve(result).finally(restore);
									restore();
									return result;
								})(0, 0, 1, len5 * 1);
								ptr5 >>>= 0;
								if (ptr5 % 1 != 0) throw new WebAssemblyRuntimeError("realloc return: result not aligned");
								if (ptr5 > memory0.buffer.byteLength || len5 > Math.floor((memory0.buffer.byteLength - ptr5) / 1)) throw new WebAssemblyRuntimeError("realloc return: beyond end of memory");
								let valData5;
								let valLenBytes5 = len5 * 1;
								if (Array.isArray(val5)) {
									let offset = 0;
									let dv5 = new DataView(memory0.buffer);
									for (let v of val5) {
										_requireValidNumericPrimitive.bind(null, "u8")(v);
										dv5.setUint8(ptr5 + offset, v, !0);
										offset += 1;
									}
								} else {
									valData5 = new Uint8Array(val5.buffer || val5, val5.byteOffset, valLenBytes5);
									new Uint8Array(memory0.buffer, ptr5, valLenBytes5).set(valData5);
								}
								variant7_0 = 0;
								variant7_1 = toUint16(_jcoStrictNumericContext, v0_0);
								variant7_2 = +!!v0_1;
								variant7_3 = result4;
								variant7_4 = len4;
								variant7_5 = ptr5;
								variant7_6 = len5;
								break;
							}
							case "err": {
								let e = variant7.val;
								var val6 = e;
								let enum6;
								switch (val6) {
									case "dns":
										enum6 = 0;
										break;
									case "connect":
										enum6 = 1;
										break;
									case "tls":
										enum6 = 2;
										break;
									case "timeout":
										enum6 = 3;
										break;
									case "limit":
										enum6 = 4;
										break;
									case "queue-full":
										enum6 = 5;
										break;
									case "cancelled":
										enum6 = 6;
										break;
									default:
										e instanceof Error && console.error(e);
										throw TypeError(`"${val6}" is not one of the cases of fetch-error`);
								}
								variant7_0 = 1;
								variant7_1 = enum6;
								variant7_2 = 0;
								variant7_3 = 0;
								variant7_4 = 0;
								variant7_5 = 0;
								variant7_6 = 0;
								break;
							}
							default:
								_debugLog("ERROR: invalid value (expected result as object with 'tag' member)", {
									value: variant7,
									valueType: typeof variant7
								});
								throw TypeError("invalid variant specified for result");
						}
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"complete-fetch\"][Instruction::CallWasm] enter", {
							funcName: "complete-fetch",
							paramCount: 8,
							async: !1,
							postReturn: !1
						});
						let ret;
						try {
							ret = _withGlobalCurrentThreadMeta(CURRENT_TASK_META, {
								taskID: task.id(),
								threadID,
								componentIdx: task.componentIdx(),
								fn: () => engine090CompleteFetch(toUint64(_jcoStrictNumericContext, arg0), variant7_0, variant7_1, variant7_2, variant7_3, variant7_4, variant7_5, variant7_6)
							});
						} catch (err) {
							_debugLog("[Instruction::CallWasm] error during sync call", {
								taskID: task.id(),
								err
							});
							getOrCreateAsyncState(_jcoComponentStateLookupContext, 0).markTrapped(err);
							task.setErrored(err);
							task.reject(err);
							task.exit();
							throw err;
						}
						task.endFirstSlice();
						var bool8 = ret;
						_debugLog("[iface=\"tinybrowser:browser/engine@0.9.0\", function=\"complete-fetch\"][Instruction::Return]", {
							funcName: "complete-fetch",
							paramCount: 1,
							async: !1,
							postReturn: !1
						});
						task.resolve([bool8 == 0 ? !1 : bool8 == 1 || throwInvalidBool()]);
						task.exit();
						return bool8 == 0 ? !1 : bool8 == 1 || throwInvalidBool();
					} catch (err) {
						if (!task.isResolvedState()) {
							task.setErrored(err);
							task.reject(err);
						}
						task.isExited() || task.exit({ skipExclusiveLockCheck: !0 });
						throw err;
					}
				}
			});
		}
		let trampoline0 = (rep) => rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable7, rep);
		let trampoline1 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 1,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline1.manuallyAsync,
			paramLiftFns: [_liftFlatU64],
			resultLowerFns: [],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline1
		});
		function trampoline2(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable7, handle);
			handleEntry.own && callResourceDestructor(_jcoResourceDestructorContext, {
				componentIdx: 0,
				dtor: exports0[26],
				rep: handleEntry.rep
			});
		}
		let trampoline3 = (rep) => rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable8, rep);
		let trampoline4 = (rep) => rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable9, rep);
		let trampoline5 = (rep) => rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable10, rep);
		let trampoline6 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 6,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline6.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatU64.bind(void 0, _jcoStrictNumericContext)],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline6
		});
		function trampoline7(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable1, handle);
			if (handleEntry.own) {
				let rsc = captureTable1.get(handleEntry.rep);
				if (rsc) {
					captureTable1.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else Error$1[symbolCabiDispose] && Error$1[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline8(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable0, handle);
			if (handleEntry.own) {
				let rsc = captureTable0.get(handleEntry.rep);
				if (rsc) {
					captureTable0.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else Pollable[symbolCabiDispose] && Pollable[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline9(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable2, handle);
			if (handleEntry.own) {
				let rsc = captureTable2.get(handleEntry.rep);
				if (rsc) {
					captureTable2.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else InputStream[symbolCabiDispose] && InputStream[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline10(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable3, handle);
			if (handleEntry.own) {
				let rsc = captureTable3.get(handleEntry.rep);
				if (rsc) {
					captureTable3.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else OutputStream[symbolCabiDispose] && OutputStream[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline11(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable4, handle);
			if (handleEntry.own) {
				let rsc = captureTable4.get(handleEntry.rep);
				if (rsc) {
					captureTable4.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else TerminalInput[symbolCabiDispose] && TerminalInput[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline12(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable5, handle);
			if (handleEntry.own) {
				let rsc = captureTable5.get(handleEntry.rep);
				if (rsc) {
					captureTable5.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else TerminalOutput[symbolCabiDispose] && TerminalOutput[symbolCabiDispose](handleEntry.rep);
			}
		}
		function trampoline13(handle) {
			let handleEntry = rscTableRemove(_jcoResourceRemoveContext, handleTable6, handle);
			if (handleEntry.own) {
				let rsc = captureTable6.get(handleEntry.rep);
				if (rsc) {
					captureTable6.delete(handleEntry.rep);
					STORE_TRAP.disposed.add(rsc);
					rsc[symbolDispose] && rsc[symbolDispose]();
				} else Descriptor[symbolCabiDispose] && Descriptor[symbolCabiDispose](handleEntry.rep);
			}
		}
		let trampoline14 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 14,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline14.manuallyAsync,
			paramLiftFns: [_liftFlatResult(_jcoLiftVariantContext, {
				caseMetas: [[
					"ok",
					null,
					0,
					0,
					0,
					[]
				], [
					"err",
					null,
					0,
					0,
					0,
					[]
				]],
				variantSize32: 1,
				variantAlign32: 1,
				variantPayloadOffset32: 1,
				variantFlatCount: 1,
				variantPayloadFlatTypes: []
			})],
			resultLowerFns: [],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline14
		});
		let trampoline15 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 15,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline15.manuallyAsync,
			paramLiftFns: [_liftFlatU8],
			resultLowerFns: [],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline15
		});
		let trampoline16 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 16,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline16.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 0)],
			resultLowerFns: [],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline16
		});
		let trampoline17 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 17,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline17.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 2)],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 0,
				lowerFn: function lowerImportedOwnedHost_Pollable(obj) {
					if (!(obj instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt0) >>> 0;
						captureTable0.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline17
		});
		let trampoline18 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 18,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline18.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 3)],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 0,
				lowerFn: function lowerImportedOwnedHost_Pollable(obj) {
					if (!(obj instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt0) >>> 0;
						captureTable0.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline18
		});
		let trampoline19 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 19,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline19.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 2,
				lowerFn: function lowerImportedOwnedHost_InputStream(obj) {
					if (!(obj instanceof InputStream)) throw TypeError("Resource error: Not a valid \"InputStream\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt2) >>> 0;
						captureTable2.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable2, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline19
		});
		let trampoline20 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 20,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline20.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 3,
				lowerFn: function lowerImportedOwnedHost_OutputStream(obj) {
					if (!(obj instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt3) >>> 0;
						captureTable3.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline20
		});
		let trampoline21 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 21,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline21.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 3,
				lowerFn: function lowerImportedOwnedHost_OutputStream(obj) {
					if (!(obj instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt3) >>> 0;
						captureTable3.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline21
		});
		let trampoline22 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 22,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline22.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatU64.bind(void 0, _jcoStrictNumericContext)],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline22
		});
		let trampoline23 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 23,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline23.manuallyAsync,
			paramLiftFns: [_liftFlatU64],
			resultLowerFns: [_lowerFlatOwn(_jcoStrictNumericContext, {
				componentIdx: 0,
				tableIdx: 0,
				lowerFn: function lowerImportedOwnedHost_Pollable(obj) {
					if (!(obj instanceof Pollable)) throw TypeError("Resource error: Not a valid \"Pollable\" resource.");
					let handle = obj[symbolRscHandle];
					if (!handle) {
						let rep = (obj[symbolRscRep] ?? ++captureCnt0) >>> 0;
						captureTable0.set(rep, obj);
						handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable0, rep);
					}
					return handle;
				}
			})],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: null,
			stringEncoding: "utf8",
			getMemoryFn: () => null,
			getReallocFn: void 0,
			importFn: _trampoline23
		});
		let trampoline24 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 24,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline24.manuallyAsync,
			paramLiftFns: [_liftFlatRecord({
				fieldMetas: [
					[
						"id",
						_liftFlatU64,
						8,
						8
					],
					[
						"owner",
						_liftFlatU64,
						8,
						8
					],
					[
						"method",
						_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
						8,
						4
					],
					[
						"url",
						_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
						8,
						4
					],
					[
						"headers",
						_liftFlatList(_jcoLiftListContext, {
							elemLiftFn: _liftFlatRecord({
								fieldMetas: [[
									"name",
									_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
									8,
									4
								], [
									"value",
									_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
									8,
									4
								]],
								size32: 16,
								align32: 4
							}),
							elemAlign32: 4,
							elemSize32: 16,
							typedArray: void 0
						}),
						8,
						4
					],
					[
						"body",
						_liftFlatOption(_jcoLiftVariantContext, {
							caseMetas: [[
								"none",
								null,
								0,
								0,
								0,
								[]
							], [
								"some",
								_liftFlatList(_jcoLiftListContext, {
									elemLiftFn: _liftFlatU8,
									elemAlign32: 1,
									elemSize32: 1,
									typedArray: Uint8Array
								}),
								8,
								4,
								2,
								["i32", "i32"]
							]],
							variantSize32: 12,
							variantAlign32: 4,
							variantPayloadOffset32: 4,
							variantFlatCount: 3,
							variantPayloadFlatTypes: ["i32", "i32"],
							payloadMaybeNull: !1
						}),
						12,
						4
					],
					[
						"timeoutMs",
						_liftFlatOption(_jcoLiftVariantContext, {
							caseMetas: [[
								"none",
								null,
								0,
								0,
								0,
								[]
							], [
								"some",
								_liftFlatU64,
								8,
								8,
								1,
								["i64"]
							]],
							variantSize32: 16,
							variantAlign32: 8,
							variantPayloadOffset32: 8,
							variantFlatCount: 2,
							variantPayloadFlatTypes: ["i64"],
							payloadMaybeNull: !1
						}),
						16,
						8
					],
					[
						"maxBodyBytes",
						_liftFlatU64,
						8,
						8
					]
				],
				size32: 80,
				align32: 8
			})],
			resultLowerFns: [_lowerFlatBool.bind(void 0, _jcoStrictNumericContext)],
			hasResultPointer: !1,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline24
		});
		let trampoline25 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 25,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline25.manuallyAsync,
			paramLiftFns: [
				_liftFlatU64,
				_liftFlatEnum(_jcoLiftVariantContext, {
					caseMetas: [
						[
							"alert",
							null,
							1,
							1,
							1
						],
						[
							"confirm",
							null,
							1,
							1,
							1
						],
						[
							"prompt",
							null,
							1,
							1,
							1
						]
					],
					variantSize32: 1,
					variantAlign32: 1,
					variantPayloadOffset32: 1,
					variantFlatCount: 1
				}),
				_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
				_liftFlatOption(_jcoLiftVariantContext, {
					caseMetas: [[
						"none",
						null,
						0,
						0,
						0,
						[]
					], [
						"some",
						_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
						8,
						4,
						2,
						["i32", "i32"]
					]],
					variantSize32: 12,
					variantAlign32: 4,
					variantPayloadOffset32: 4,
					variantFlatCount: 3,
					variantPayloadFlatTypes: ["i32", "i32"],
					payloadMaybeNull: !1
				})
			],
			resultLowerFns: [_lowerFlatVariant(_jcoStrictNumericContext, {
				caseMetas: [[
					"accepted",
					_lowerFlatOption(_jcoStrictNumericContext, {
						caseMetas: [[
							"none",
							null,
							0,
							0,
							0
						], [
							"some",
							_lowerFlatStringAny.bind(void 0, _jcoLowerStringContext),
							8,
							4,
							2
						]],
						variantSize32: 12,
						variantAlign32: 4,
						variantPayloadOffset32: 4,
						variantFlatCount: 3,
						payloadMaybeNull: !1
					}),
					12,
					4,
					3
				], [
					"dismissed",
					null,
					0,
					0,
					0
				]],
				variantSize32: 16,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 4
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline25
		});
		let trampoline26 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 26,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline26.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatTuple({
				elemLowerMetas: [[
					_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
					8,
					8
				], [
					_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
					8,
					8
				]],
				size32: 16,
				align32: 8
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline26
		});
		let trampoline27 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 27,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline27.manuallyAsync,
			paramLiftFns: [_liftFlatList(_jcoLiftListContext, {
				elemLiftFn: _liftFlatBorrow.bind(null, 0),
				elemAlign32: 4,
				elemSize32: 4,
				typedArray: void 0
			})],
			resultLowerFns: [_lowerFlatList(_jcoLowerListContext, {
				elemLowerFn: _lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
				elemSize32: 4,
				elemAlign32: 4,
				typedArray: Uint32Array
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline27
		});
		let trampoline28 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 28,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline28.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 2), _liftFlatU64],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatList(_jcoLowerListContext, {
						elemLowerFn: _lowerFlatU8.bind(void 0, _jcoStrictNumericContext),
						elemSize32: 1,
						elemAlign32: 1,
						typedArray: Uint8Array
					}),
					12,
					4,
					4
				], [
					"err",
					_lowerFlatVariant(_jcoStrictNumericContext, {
						caseMetas: [[
							"last-operation-failed",
							_lowerFlatOwn(_jcoStrictNumericContext, {
								componentIdx: 0,
								tableIdx: 1,
								lowerFn: function lowerImportedOwnedHost_Error$1(obj) {
									if (!(obj instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error$1\" resource.");
									let handle = obj[symbolRscHandle];
									if (!handle) {
										let rep = (obj[symbolRscRep] ?? ++captureCnt1) >>> 0;
										captureTable1.set(rep, obj);
										handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
									}
									return handle;
								}
							}),
							4,
							4,
							1
						], [
							"closed",
							null,
							0,
							0,
							0
						]],
						variantSize32: 8,
						variantAlign32: 4,
						variantPayloadOffset32: 4,
						variantFlatCount: 2
					}),
					12,
					4,
					4
				]],
				variantSize32: 12,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline28
		});
		let trampoline29 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 29,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline29.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 3)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
					16,
					8,
					8
				], [
					"err",
					_lowerFlatVariant(_jcoStrictNumericContext, {
						caseMetas: [[
							"last-operation-failed",
							_lowerFlatOwn(_jcoStrictNumericContext, {
								componentIdx: 0,
								tableIdx: 1,
								lowerFn: function lowerImportedOwnedHost_Error$1(obj) {
									if (!(obj instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error$1\" resource.");
									let handle = obj[symbolRscHandle];
									if (!handle) {
										let rep = (obj[symbolRscRep] ?? ++captureCnt1) >>> 0;
										captureTable1.set(rep, obj);
										handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
									}
									return handle;
								}
							}),
							4,
							4,
							1
						], [
							"closed",
							null,
							0,
							0,
							0
						]],
						variantSize32: 8,
						variantAlign32: 4,
						variantPayloadOffset32: 4,
						variantFlatCount: 2
					}),
					16,
					8,
					8
				]],
				variantSize32: 16,
				variantAlign32: 8,
				variantPayloadOffset32: 8,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline29
		});
		let trampoline30 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 30,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline30.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 3), _liftFlatList(_jcoLiftListContext, {
				elemLiftFn: _liftFlatU8,
				elemAlign32: 1,
				elemSize32: 1,
				typedArray: Uint8Array
			})],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					null,
					12,
					4,
					4
				], [
					"err",
					_lowerFlatVariant(_jcoStrictNumericContext, {
						caseMetas: [[
							"last-operation-failed",
							_lowerFlatOwn(_jcoStrictNumericContext, {
								componentIdx: 0,
								tableIdx: 1,
								lowerFn: function lowerImportedOwnedHost_Error$1(obj) {
									if (!(obj instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error$1\" resource.");
									let handle = obj[symbolRscHandle];
									if (!handle) {
										let rep = (obj[symbolRscRep] ?? ++captureCnt1) >>> 0;
										captureTable1.set(rep, obj);
										handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
									}
									return handle;
								}
							}),
							4,
							4,
							1
						], [
							"closed",
							null,
							0,
							0,
							0
						]],
						variantSize32: 8,
						variantAlign32: 4,
						variantPayloadOffset32: 4,
						variantFlatCount: 2
					}),
					12,
					4,
					4
				]],
				variantSize32: 12,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline30
		});
		let trampoline31 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 31,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline31.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 3)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					null,
					12,
					4,
					4
				], [
					"err",
					_lowerFlatVariant(_jcoStrictNumericContext, {
						caseMetas: [[
							"last-operation-failed",
							_lowerFlatOwn(_jcoStrictNumericContext, {
								componentIdx: 0,
								tableIdx: 1,
								lowerFn: function lowerImportedOwnedHost_Error$1(obj) {
									if (!(obj instanceof Error$1)) throw TypeError("Resource error: Not a valid \"Error$1\" resource.");
									let handle = obj[symbolRscHandle];
									if (!handle) {
										let rep = (obj[symbolRscRep] ?? ++captureCnt1) >>> 0;
										captureTable1.set(rep, obj);
										handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable1, rep);
									}
									return handle;
								}
							}),
							4,
							4,
							1
						], [
							"closed",
							null,
							0,
							0,
							0
						]],
						variantSize32: 8,
						variantAlign32: 4,
						variantPayloadOffset32: 4,
						variantFlatCount: 2
					}),
					12,
					4,
					4
				]],
				variantSize32: 12,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline31
		});
		let trampoline32 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 32,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline32.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6), _liftFlatU64],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 2,
						lowerFn: function lowerImportedOwnedHost_InputStream(obj) {
							if (!(obj instanceof InputStream)) throw TypeError("Resource error: Not a valid \"InputStream\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt2) >>> 0;
								captureTable2.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable2, rep);
							}
							return handle;
						}
					}),
					8,
					4,
					4
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					8,
					4,
					4
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline32
		});
		let trampoline33 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 33,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline33.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6), _liftFlatU64],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 3,
						lowerFn: function lowerImportedOwnedHost_OutputStream(obj) {
							if (!(obj instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt3) >>> 0;
								captureTable3.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
							}
							return handle;
						}
					}),
					8,
					4,
					4
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					8,
					4,
					4
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline33
		});
		let trampoline34 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 34,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline34.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 3,
						lowerFn: function lowerImportedOwnedHost_OutputStream(obj) {
							if (!(obj instanceof OutputStream)) throw TypeError("Resource error: Not a valid \"OutputStream\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt3) >>> 0;
								captureTable3.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable3, rep);
							}
							return handle;
						}
					}),
					8,
					4,
					4
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					8,
					4,
					4
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline34
		});
		let trampoline35 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 35,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline35.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatFlags(_jcoLiftFlagsContext, {
						names: [
							"read",
							"write",
							"fileIntegritySync",
							"dataIntegritySync",
							"requestedWriteSync",
							"mutateDirectory"
						],
						size32: 1,
						align32: 1,
						intSizeBytes: 1
					}),
					2,
					1,
					1
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					2,
					1,
					1
				]],
				variantSize32: 2,
				variantAlign32: 1,
				variantPayloadOffset32: 1,
				variantFlatCount: 2
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline35
		});
		let trampoline36 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 36,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline36.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatRecord({
						fieldMetas: [
							[
								"type",
								_lowerFlatEnum(_jcoStrictNumericContext, {
									caseMetas: [
										[
											"unknown",
											null,
											1,
											1,
											1
										],
										[
											"block-device",
											null,
											1,
											1,
											1
										],
										[
											"character-device",
											null,
											1,
											1,
											1
										],
										[
											"directory",
											null,
											1,
											1,
											1
										],
										[
											"fifo",
											null,
											1,
											1,
											1
										],
										[
											"symbolic-link",
											null,
											1,
											1,
											1
										],
										[
											"regular-file",
											null,
											1,
											1,
											1
										],
										[
											"socket",
											null,
											1,
											1,
											1
										]
									],
									variantSize32: 1,
									variantAlign32: 1,
									variantPayloadOffset32: 1,
									variantFlatCount: 1
								}),
								1,
								1
							],
							[
								"linkCount",
								_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
								8,
								8
							],
							[
								"size",
								_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
								8,
								8
							],
							[
								"dataAccessTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							],
							[
								"dataModificationTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							],
							[
								"statusChangeTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							]
						],
						size32: 96,
						align32: 8
					}),
					104,
					8,
					8
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					104,
					8,
					8
				]],
				variantSize32: 104,
				variantAlign32: 8,
				variantPayloadOffset32: 8,
				variantFlatCount: 13
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline36
		});
		let trampoline37 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 37,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline37.manuallyAsync,
			paramLiftFns: [
				_liftFlatBorrow.bind(null, 6),
				_liftFlatFlags(_jcoLiftFlagsContext, {
					names: ["symlinkFollow"],
					size32: 1,
					align32: 1,
					intSizeBytes: 1
				}),
				_liftFlatStringAny.bind(void 0, _jcoLiftStringContext)
			],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatRecord({
						fieldMetas: [
							[
								"type",
								_lowerFlatEnum(_jcoStrictNumericContext, {
									caseMetas: [
										[
											"unknown",
											null,
											1,
											1,
											1
										],
										[
											"block-device",
											null,
											1,
											1,
											1
										],
										[
											"character-device",
											null,
											1,
											1,
											1
										],
										[
											"directory",
											null,
											1,
											1,
											1
										],
										[
											"fifo",
											null,
											1,
											1,
											1
										],
										[
											"symbolic-link",
											null,
											1,
											1,
											1
										],
										[
											"regular-file",
											null,
											1,
											1,
											1
										],
										[
											"socket",
											null,
											1,
											1,
											1
										]
									],
									variantSize32: 1,
									variantAlign32: 1,
									variantPayloadOffset32: 1,
									variantFlatCount: 1
								}),
								1,
								1
							],
							[
								"linkCount",
								_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
								8,
								8
							],
							[
								"size",
								_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
								8,
								8
							],
							[
								"dataAccessTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							],
							[
								"dataModificationTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							],
							[
								"statusChangeTimestamp",
								_lowerFlatOption(_jcoStrictNumericContext, {
									caseMetas: [[
										"none",
										null,
										0,
										0,
										0
									], [
										"some",
										_lowerFlatRecord({
											fieldMetas: [[
												"seconds",
												_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
												8,
												8
											], [
												"nanoseconds",
												_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
												4,
												4
											]],
											size32: 16,
											align32: 8
										}),
										16,
										8,
										2
									]],
									variantSize32: 24,
									variantAlign32: 8,
									variantPayloadOffset32: 8,
									variantFlatCount: 3,
									payloadMaybeNull: !1
								}),
								24,
								8
							]
						],
						size32: 96,
						align32: 8
					}),
					104,
					8,
					8
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					104,
					8,
					8
				]],
				variantSize32: 104,
				variantAlign32: 8,
				variantPayloadOffset32: 8,
				variantFlatCount: 13
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline37
		});
		let trampoline38 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 38,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline38.manuallyAsync,
			paramLiftFns: [
				_liftFlatBorrow.bind(null, 6),
				_liftFlatFlags(_jcoLiftFlagsContext, {
					names: ["symlinkFollow"],
					size32: 1,
					align32: 1,
					intSizeBytes: 1
				}),
				_liftFlatStringAny.bind(void 0, _jcoLiftStringContext),
				_liftFlatFlags(_jcoLiftFlagsContext, {
					names: [
						"create",
						"directory",
						"exclusive",
						"truncate"
					],
					size32: 1,
					align32: 1,
					intSizeBytes: 1
				}),
				_liftFlatFlags(_jcoLiftFlagsContext, {
					names: [
						"read",
						"write",
						"fileIntegritySync",
						"dataIntegritySync",
						"requestedWriteSync",
						"mutateDirectory"
					],
					size32: 1,
					align32: 1,
					intSizeBytes: 1
				})
			],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 6,
						lowerFn: function lowerImportedOwnedHost_Descriptor(obj) {
							if (!(obj instanceof Descriptor)) throw TypeError("Resource error: Not a valid \"Descriptor\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt6) >>> 0;
								captureTable6.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable6, rep);
							}
							return handle;
						}
					}),
					8,
					4,
					4
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					8,
					4,
					4
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline38
		});
		let trampoline39 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 39,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline39.manuallyAsync,
			paramLiftFns: [_liftFlatBorrow.bind(null, 6)],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatRecord({
						fieldMetas: [[
							"lower",
							_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
							8,
							8
						], [
							"upper",
							_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
							8,
							8
						]],
						size32: 16,
						align32: 8
					}),
					24,
					8,
					8
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					24,
					8,
					8
				]],
				variantSize32: 24,
				variantAlign32: 8,
				variantPayloadOffset32: 8,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline39
		});
		let trampoline40 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 40,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline40.manuallyAsync,
			paramLiftFns: [
				_liftFlatBorrow.bind(null, 6),
				_liftFlatFlags(_jcoLiftFlagsContext, {
					names: ["symlinkFollow"],
					size32: 1,
					align32: 1,
					intSizeBytes: 1
				}),
				_liftFlatStringAny.bind(void 0, _jcoLiftStringContext)
			],
			resultLowerFns: [_lowerFlatResult(_jcoStrictNumericContext, {
				caseMetas: [[
					"ok",
					_lowerFlatRecord({
						fieldMetas: [[
							"lower",
							_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
							8,
							8
						], [
							"upper",
							_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
							8,
							8
						]],
						size32: 16,
						align32: 8
					}),
					24,
					8,
					8
				], [
					"err",
					_lowerFlatEnum(_jcoStrictNumericContext, {
						caseMetas: [
							[
								"access",
								null,
								1,
								1,
								1
							],
							[
								"would-block",
								null,
								1,
								1,
								1
							],
							[
								"already",
								null,
								1,
								1,
								1
							],
							[
								"bad-descriptor",
								null,
								1,
								1,
								1
							],
							[
								"busy",
								null,
								1,
								1,
								1
							],
							[
								"deadlock",
								null,
								1,
								1,
								1
							],
							[
								"quota",
								null,
								1,
								1,
								1
							],
							[
								"exist",
								null,
								1,
								1,
								1
							],
							[
								"file-too-large",
								null,
								1,
								1,
								1
							],
							[
								"illegal-byte-sequence",
								null,
								1,
								1,
								1
							],
							[
								"in-progress",
								null,
								1,
								1,
								1
							],
							[
								"interrupted",
								null,
								1,
								1,
								1
							],
							[
								"invalid",
								null,
								1,
								1,
								1
							],
							[
								"io",
								null,
								1,
								1,
								1
							],
							[
								"is-directory",
								null,
								1,
								1,
								1
							],
							[
								"loop",
								null,
								1,
								1,
								1
							],
							[
								"too-many-links",
								null,
								1,
								1,
								1
							],
							[
								"message-size",
								null,
								1,
								1,
								1
							],
							[
								"name-too-long",
								null,
								1,
								1,
								1
							],
							[
								"no-device",
								null,
								1,
								1,
								1
							],
							[
								"no-entry",
								null,
								1,
								1,
								1
							],
							[
								"no-lock",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-memory",
								null,
								1,
								1,
								1
							],
							[
								"insufficient-space",
								null,
								1,
								1,
								1
							],
							[
								"not-directory",
								null,
								1,
								1,
								1
							],
							[
								"not-empty",
								null,
								1,
								1,
								1
							],
							[
								"not-recoverable",
								null,
								1,
								1,
								1
							],
							[
								"unsupported",
								null,
								1,
								1,
								1
							],
							[
								"no-tty",
								null,
								1,
								1,
								1
							],
							[
								"no-such-device",
								null,
								1,
								1,
								1
							],
							[
								"overflow",
								null,
								1,
								1,
								1
							],
							[
								"not-permitted",
								null,
								1,
								1,
								1
							],
							[
								"pipe",
								null,
								1,
								1,
								1
							],
							[
								"read-only",
								null,
								1,
								1,
								1
							],
							[
								"invalid-seek",
								null,
								1,
								1,
								1
							],
							[
								"text-file-busy",
								null,
								1,
								1,
								1
							],
							[
								"cross-device",
								null,
								1,
								1,
								1
							]
						],
						variantSize32: 1,
						variantAlign32: 1,
						variantPayloadOffset32: 1,
						variantFlatCount: 1
					}),
					24,
					8,
					8
				]],
				variantSize32: 24,
				variantAlign32: 8,
				variantPayloadOffset32: 8,
				variantFlatCount: 3
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline40
		});
		let trampoline41 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 41,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline41.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatList(_jcoLowerListContext, {
				elemLowerFn: _lowerFlatTuple({
					elemLowerMetas: [[
						_lowerFlatStringAny.bind(void 0, _jcoLowerStringContext),
						8,
						4
					], [
						_lowerFlatStringAny.bind(void 0, _jcoLowerStringContext),
						8,
						4
					]],
					size32: 16,
					align32: 4
				}),
				elemSize32: 16,
				elemAlign32: 4,
				typedArray: void 0
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline41
		});
		let trampoline42 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 42,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline42.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOption(_jcoStrictNumericContext, {
				caseMetas: [[
					"none",
					null,
					0,
					0,
					0
				], [
					"some",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 4,
						lowerFn: function lowerImportedOwnedHost_TerminalInput(obj) {
							if (!(obj instanceof TerminalInput)) throw TypeError("Resource error: Not a valid \"TerminalInput\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt4) >>> 0;
								captureTable4.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable4, rep);
							}
							return handle;
						}
					}),
					4,
					4,
					1
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2,
				payloadMaybeNull: !1
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline42
		});
		let trampoline43 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 43,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline43.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOption(_jcoStrictNumericContext, {
				caseMetas: [[
					"none",
					null,
					0,
					0,
					0
				], [
					"some",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 5,
						lowerFn: function lowerImportedOwnedHost_TerminalOutput(obj) {
							if (!(obj instanceof TerminalOutput)) throw TypeError("Resource error: Not a valid \"TerminalOutput\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt5) >>> 0;
								captureTable5.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable5, rep);
							}
							return handle;
						}
					}),
					4,
					4,
					1
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2,
				payloadMaybeNull: !1
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline43
		});
		let trampoline44 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 44,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline44.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatOption(_jcoStrictNumericContext, {
				caseMetas: [[
					"none",
					null,
					0,
					0,
					0
				], [
					"some",
					_lowerFlatOwn(_jcoStrictNumericContext, {
						componentIdx: 0,
						tableIdx: 5,
						lowerFn: function lowerImportedOwnedHost_TerminalOutput(obj) {
							if (!(obj instanceof TerminalOutput)) throw TypeError("Resource error: Not a valid \"TerminalOutput\" resource.");
							let handle = obj[symbolRscHandle];
							if (!handle) {
								let rep = (obj[symbolRscRep] ?? ++captureCnt5) >>> 0;
								captureTable5.set(rep, obj);
								handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable5, rep);
							}
							return handle;
						}
					}),
					4,
					4,
					1
				]],
				variantSize32: 8,
				variantAlign32: 4,
				variantPayloadOffset32: 4,
				variantFlatCount: 2,
				payloadMaybeNull: !1
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline44
		});
		let trampoline45 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 45,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline45.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatRecord({
				fieldMetas: [[
					"seconds",
					_lowerFlatU64.bind(void 0, _jcoStrictNumericContext),
					8,
					8
				], [
					"nanoseconds",
					_lowerFlatU32.bind(void 0, _jcoStrictNumericContext),
					4,
					4
				]],
				size32: 16,
				align32: 8
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: void 0,
			importFn: _trampoline45
		});
		let trampoline46 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 46,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline46.manuallyAsync,
			paramLiftFns: [],
			resultLowerFns: [_lowerFlatList(_jcoLowerListContext, {
				elemLowerFn: _lowerFlatTuple({
					elemLowerMetas: [[
						_lowerFlatOwn(_jcoStrictNumericContext, {
							componentIdx: 0,
							tableIdx: 6,
							lowerFn: function lowerImportedOwnedHost_Descriptor(obj) {
								if (!(obj instanceof Descriptor)) throw TypeError("Resource error: Not a valid \"Descriptor\" resource.");
								let handle = obj[symbolRscHandle];
								if (!handle) {
									let rep = (obj[symbolRscRep] ?? ++captureCnt6) >>> 0;
									captureTable6.set(rep, obj);
									handle = rscTableCreateOwn(HANDLE_INDEX_SPACES, handleTable6, rep);
								}
								return handle;
							}
						}),
						4,
						4
					], [
						_lowerFlatStringAny.bind(void 0, _jcoLowerStringContext),
						8,
						4
					]],
					size32: 12,
					align32: 4
				}),
				elemSize32: 12,
				elemAlign32: 4,
				typedArray: void 0
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline46
		});
		let trampoline47 = _lowerImportBackwardsCompat.bind(null, _jcoTaskCompatImportContext, {
			trampolineIdx: 47,
			componentIdx: 0,
			isAsync: !1,
			isManualAsync: _trampoline47.manuallyAsync,
			paramLiftFns: [_liftFlatU64],
			resultLowerFns: [_lowerFlatList(_jcoLowerListContext, {
				elemLowerFn: _lowerFlatU8.bind(void 0, _jcoStrictNumericContext),
				elemSize32: 1,
				elemAlign32: 1,
				typedArray: Uint8Array
			})],
			hasResultPointer: !0,
			funcTypeIsAsync: !1,
			getCallbackFn: () => null,
			getPostReturnFn: () => null,
			isCancellable: !1,
			memoryIdx: 0,
			stringEncoding: "utf8",
			getMemoryFn: () => memory0,
			getReallocFn: () => realloc0,
			importFn: _trampoline47
		});
		let _initTask0;
		let _initTaskID0;
		let _initThreadID0;
		try {
			{
				let { task, taskID, threadID } = createNewCurrentImplicitThread(_jcoTaskCreateContext, {
					componentIdx: 0,
					isAsync: !1,
					callingWasmExport: !0,
					entryFnName: "<initialize>"
				});
				_initTask0 = task;
				_initTaskID0 = taskID;
				_initThreadID0 = threadID;
				_setGlobalCurrentThreadMeta(CURRENT_TASK_META, {
					componentIdx: 0,
					taskID,
					threadID
				});
			}
			({exports: exports0} = yield instantiateCore(yield module1));
			({exports: exports1} = yield instantiateCore(yield module0, {
				"[export]tinybrowser:browser/engine@0.9.0": {
					"[resource-drop]tab": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline2), !0), { _jcoMaySuspend: !1 }),
					"[resource-new]cdp-session": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline3), !0), { _jcoMaySuspend: !1 }),
					"[resource-new]context": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline4), !0), { _jcoMaySuspend: !1 }),
					"[resource-new]tab": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline0), !0), { _jcoMaySuspend: !1 }),
					"[resource-new]webdriver-core": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline5), !0), { _jcoMaySuspend: !1 })
				},
				"tinybrowser:browser/host@0.9.0": {
					"cancel-fetch": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline1, !1), { _jcoMaySuspend: !1 }),
					"start-fetch": Object.assign(exports0[0], { _jcoMaySuspend: !1 }),
					"user-prompt": Object.assign(exports0[1], { _jcoMaySuspend: !1 })
				},
				"wasi:cli/environment@0.2.12": { "get-environment": Object.assign(exports0[17], { _jcoMaySuspend: !1 }) },
				"wasi:cli/exit@0.2.12": {
					exit: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline14, !1), { _jcoMaySuspend: !1 }),
					"exit-with-code": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline15, !1), { _jcoMaySuspend: !1 })
				},
				"wasi:cli/stderr@0.2.12": { "get-stderr": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline21, !1), { _jcoMaySuspend: !1 }) },
				"wasi:cli/stdin@0.2.12": { "get-stdin": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline19, !1), { _jcoMaySuspend: !1 }) },
				"wasi:cli/stdout@0.2.12": { "get-stdout": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline20, !1), { _jcoMaySuspend: !1 }) },
				"wasi:cli/terminal-input@0.2.12": { "[resource-drop]terminal-input": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline11), !0), { _jcoMaySuspend: !1 }) },
				"wasi:cli/terminal-output@0.2.12": { "[resource-drop]terminal-output": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline12), !0), { _jcoMaySuspend: !1 }) },
				"wasi:cli/terminal-stderr@0.2.12": { "get-terminal-stderr": Object.assign(exports0[20], { _jcoMaySuspend: !1 }) },
				"wasi:cli/terminal-stdin@0.2.12": { "get-terminal-stdin": Object.assign(exports0[18], { _jcoMaySuspend: !1 }) },
				"wasi:cli/terminal-stdout@0.2.12": { "get-terminal-stdout": Object.assign(exports0[19], { _jcoMaySuspend: !1 }) },
				"wasi:clocks/monotonic-clock@0.2.12": {
					now: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline22, !1), { _jcoMaySuspend: !1 }),
					"subscribe-duration": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline23, !1), { _jcoMaySuspend: !1 })
				},
				"wasi:clocks/wall-clock@0.2.12": { now: Object.assign(exports0[21], { _jcoMaySuspend: !1 }) },
				"wasi:filesystem/preopens@0.2.12": { "get-directories": Object.assign(exports0[22], { _jcoMaySuspend: !1 }) },
				"wasi:filesystem/types@0.2.12": {
					"[method]descriptor.append-via-stream": Object.assign(exports0[10], { _jcoMaySuspend: !1 }),
					"[method]descriptor.get-flags": Object.assign(exports0[11], { _jcoMaySuspend: !1 }),
					"[method]descriptor.metadata-hash": Object.assign(exports0[15], { _jcoMaySuspend: !1 }),
					"[method]descriptor.metadata-hash-at": Object.assign(exports0[16], { _jcoMaySuspend: !1 }),
					"[method]descriptor.open-at": Object.assign(exports0[14], { _jcoMaySuspend: !1 }),
					"[method]descriptor.read-via-stream": Object.assign(exports0[8], { _jcoMaySuspend: !1 }),
					"[method]descriptor.stat": Object.assign(exports0[12], { _jcoMaySuspend: !1 }),
					"[method]descriptor.stat-at": Object.assign(exports0[13], { _jcoMaySuspend: !1 }),
					"[method]descriptor.write-via-stream": Object.assign(exports0[9], { _jcoMaySuspend: !1 }),
					"[resource-drop]descriptor": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline13), !0), { _jcoMaySuspend: !1 })
				},
				"wasi:io/error@0.2.12": { "[resource-drop]error": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline7), !0), { _jcoMaySuspend: !1 }) },
				"wasi:io/poll@0.2.12": {
					"[method]pollable.block": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline16, !1), { _jcoMaySuspend: !1 }),
					"[resource-drop]pollable": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline8), !0), { _jcoMaySuspend: !1 }),
					poll: Object.assign(exports0[3], { _jcoMaySuspend: !1 })
				},
				"wasi:io/streams@0.2.12": {
					"[method]input-stream.read": Object.assign(exports0[4], { _jcoMaySuspend: !1 }),
					"[method]input-stream.subscribe": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline17, !1), { _jcoMaySuspend: !1 }),
					"[method]output-stream.blocking-flush": Object.assign(exports0[7], { _jcoMaySuspend: !1 }),
					"[method]output-stream.check-write": Object.assign(exports0[5], { _jcoMaySuspend: !1 }),
					"[method]output-stream.subscribe": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline18, !1), { _jcoMaySuspend: !1 }),
					"[method]output-stream.write": Object.assign(exports0[6], { _jcoMaySuspend: !1 }),
					"[resource-drop]input-stream": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline9), !0), { _jcoMaySuspend: !1 }),
					"[resource-drop]output-stream": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, _guardMayLeave(_jcoComponentMayLeaveContext, 0, trampoline10), !0), { _jcoMaySuspend: !1 })
				},
				"wasi:random/insecure-seed@0.2.12": { "insecure-seed": Object.assign(exports0[2], { _jcoMaySuspend: !1 }) },
				"wasi:random/random@0.2.0": { "get-random-u64": Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline6, !1), { _jcoMaySuspend: !1 }) },
				"wasi:random/random@0.2.12": { "get-random-bytes": Object.assign(exports0[23], { _jcoMaySuspend: !1 }) }
			}));
			memory0 = exports1.memory;
			realloc0 = (oldPtr, oldSize, align, newSize) => exports1.cabi_realloc(oldPtr, oldSize, align, newSize) >>> 0;
			try {
				WebAssembly.promising(exports1.cabi_realloc);
			} catch {}
			({exports: exports2} = yield instantiateCore(yield module2, (_setGlobalCurrentThreadMeta(CURRENT_TASK_META, {
				componentIdx: 0,
				taskID: _initTaskID0,
				threadID: _initThreadID0
			}), {
				actual: {
					0: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline24, !1), { _jcoMaySuspend: !1 }),
					1: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline25, !1), { _jcoMaySuspend: !1 }),
					10: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline34, !1), { _jcoMaySuspend: !1 }),
					11: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline35, !1), { _jcoMaySuspend: !1 }),
					12: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline36, !1), { _jcoMaySuspend: !1 }),
					13: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline37, !1), { _jcoMaySuspend: !1 }),
					14: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline38, !1), { _jcoMaySuspend: !1 }),
					15: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline39, !1), { _jcoMaySuspend: !1 }),
					16: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline40, !1), { _jcoMaySuspend: !1 }),
					17: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline41, !1), { _jcoMaySuspend: !1 }),
					18: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline42, !1), { _jcoMaySuspend: !1 }),
					19: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline43, !1), { _jcoMaySuspend: !1 }),
					2: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline26, !1), { _jcoMaySuspend: !1 }),
					20: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline44, !1), { _jcoMaySuspend: !1 }),
					21: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline45, !1), { _jcoMaySuspend: !1 }),
					22: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline46, !1), { _jcoMaySuspend: !1 }),
					23: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline47, !1), { _jcoMaySuspend: !1 }),
					24: Object.assign(exports1["tinybrowser:browser/engine@0.9.0#[dtor]cdp-session"], { _jcoMaySuspend: !1 }),
					25: Object.assign(exports1["tinybrowser:browser/engine@0.9.0#[dtor]context"], { _jcoMaySuspend: !1 }),
					26: Object.assign(exports1["tinybrowser:browser/engine@0.9.0#[dtor]tab"], { _jcoMaySuspend: !1 }),
					27: Object.assign(exports1["tinybrowser:browser/engine@0.9.0#[dtor]webdriver-core"], { _jcoMaySuspend: !1 }),
					3: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline27, !1), { _jcoMaySuspend: !1 }),
					4: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline28, !1), { _jcoMaySuspend: !1 }),
					5: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline29, !1), { _jcoMaySuspend: !1 }),
					6: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline30, !1), { _jcoMaySuspend: !1 }),
					7: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline31, !1), { _jcoMaySuspend: !1 }),
					8: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline32, !1), { _jcoMaySuspend: !1 }),
					9: Object.assign(_guardTrap(_jcoComponentRecordTrapContext, 0, trampoline33, !1), { _jcoMaySuspend: !1 })
				},
				main: { _initialize: Object.assign(exports1._initialize, { _jcoMaySuspend: !1 }) },
				shim: { $imports: exports0.$imports }
			})));
			postReturn0 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[constructor]cdp-session"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[constructor]cdp-session"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[constructor]cdp-session"];
			}
			postReturn1 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.user-agent"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.user-agent"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.user-agent"];
			}
			postReturn2 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.cookies"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.cookies"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.cookies"];
			}
			postReturn3 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.export-storage-state"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.export-storage-state"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.export-storage-state"];
			}
			postReturn4 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.local-storage"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.local-storage"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.local-storage"];
			}
			postReturn5 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-opened-tabs"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-opened-tabs"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-opened-tabs"];
			}
			postReturn6 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-closed-tabs"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-closed-tabs"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]context.take-closed-tabs"];
			}
			postReturn7 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.eval"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.eval"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.eval"];
			}
			postReturn8 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.last-response"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.last-response"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.last-response"];
			}
			postReturn9 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.frames"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.frames"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.frames"];
			}
			postReturn10 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.content-size"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.content-size"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.content-size"];
			}
			postReturn11 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-tree"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-tree"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-tree"];
			}
			postReturn12 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-node"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-node"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.ax-node"];
			}
			postReturn13 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.focus-node"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.focus-node"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.focus-node"];
			}
			postReturn14 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-quads"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-quads"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-quads"];
			}
			postReturn15 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-state"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-state"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-state"];
			}
			postReturn16 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-attributes"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-attributes"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.node-attributes"];
			}
			postReturn17 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.scroll-into-view"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.scroll-into-view"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.scroll-into-view"];
			}
			postReturn18 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.query-selector-all"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.query-selector-all"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.query-selector-all"];
			}
			postReturn19 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.render"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.render"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.render"];
			}
			postReturn20 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.events"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.events"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.events"];
			}
			postReturn21 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.export-tab-state"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.export-tab-state"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]tab.export-tab-state"];
			}
			postReturn22 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]cdp-session.take-outbound"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]cdp-session.take-outbound"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]cdp-session.take-outbound"];
			}
			postReturn23 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.handle-classic"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.handle-classic"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.handle-classic"];
			}
			postReturn24 = exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.take-outbound"];
			try {
				WebAssembly.promising(exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.take-outbound"]);
			} catch {
				exports1["cabi_post_tinybrowser:browser/engine@0.9.0#[method]webdriver-core.take-outbound"];
			}
		} finally {
			_clearCurrentTask(CURRENT_TASK_META, {
				componentIdx: 0,
				taskID: _initTaskID0,
				threadID: _initThreadID0
			});
			if (_initTask0) {
				_initTask0.resolve([]);
				_initTask0.exit({ skipExclusiveLockCheck: !0 });
			}
		}
		engine090ConstructorContext = exports1["tinybrowser:browser/engine@0.9.0#[constructor]context"];
		engine090MethodContextUserAgent = exports1["tinybrowser:browser/engine@0.9.0#[method]context.user-agent"];
		engine090MethodContextOpenTab = exports1["tinybrowser:browser/engine@0.9.0#[method]context.open-tab"];
		engine090MethodContextCookies = exports1["tinybrowser:browser/engine@0.9.0#[method]context.cookies"];
		engine090MethodContextExportStorageState = exports1["tinybrowser:browser/engine@0.9.0#[method]context.export-storage-state"];
		engine090MethodContextImportStorageState = exports1["tinybrowser:browser/engine@0.9.0#[method]context.import-storage-state"];
		engine090MethodContextSetCookie = exports1["tinybrowser:browser/engine@0.9.0#[method]context.set-cookie"];
		engine090MethodContextClearCookies = exports1["tinybrowser:browser/engine@0.9.0#[method]context.clear-cookies"];
		engine090MethodContextLocalStorage = exports1["tinybrowser:browser/engine@0.9.0#[method]context.local-storage"];
		engine090MethodContextClearLocalStorage = exports1["tinybrowser:browser/engine@0.9.0#[method]context.clear-local-storage"];
		engine090MethodContextAddInitScript = exports1["tinybrowser:browser/engine@0.9.0#[method]context.add-init-script"];
		engine090MethodContextRemoveInitScript = exports1["tinybrowser:browser/engine@0.9.0#[method]context.remove-init-script"];
		engine090MethodContextClearCache = exports1["tinybrowser:browser/engine@0.9.0#[method]context.clear-cache"];
		engine090MethodContextSetCacheDisabled = exports1["tinybrowser:browser/engine@0.9.0#[method]context.set-cache-disabled"];
		engine090MethodContextTakeOpenedTabs = exports1["tinybrowser:browser/engine@0.9.0#[method]context.take-opened-tabs"];
		engine090MethodContextTakeClosedTabs = exports1["tinybrowser:browser/engine@0.9.0#[method]context.take-closed-tabs"];
		engine090ConstructorTab = exports1["tinybrowser:browser/engine@0.9.0#[constructor]tab"];
		engine090MethodTabMount = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.mount"];
		engine090MethodTabGoto = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.goto"];
		engine090MethodTabBack = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.back"];
		engine090MethodTabForward = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.forward"];
		engine090MethodTabReload = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.reload"];
		engine090MethodTabCanGoBack = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.can-go-back"];
		engine090MethodTabCanGoForward = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.can-go-forward"];
		engine090MethodTabOwner = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.owner"];
		engine090MethodTabUrl = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.url"];
		engine090MethodTabLastResponse = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.last-response"];
		engine090MethodTabAddInitScript = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.add-init-script"];
		engine090MethodTabRemoveInitScript = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.remove-init-script"];
		engine090MethodTabAddBinding = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.add-binding"];
		engine090MethodTabEval = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.eval"];
		engine090MethodTabEvalBounded = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.eval-bounded"];
		engine090MethodTabEvalIn = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.eval-in"];
		engine090MethodTabEvalBoundedIn = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.eval-bounded-in"];
		engine090MethodTabFrames = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.frames"];
		engine090MethodTabContentSize = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.content-size"];
		engine090MethodTabDocumentGeneration = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.document-generation"];
		engine090MethodTabAxTree = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.ax-tree"];
		engine090MethodTabAxNode = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.ax-node"];
		engine090MethodTabNodeBox = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.node-box"];
		engine090MethodTabNodeQuads = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.node-quads"];
		engine090MethodTabNodeState = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.node-state"];
		engine090MethodTabNodeAttributes = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.node-attributes"];
		engine090MethodTabScrollIntoView = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.scroll-into-view"];
		engine090MethodTabFocusNode = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.focus-node"];
		engine090MethodTabHitTest = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.hit-test"];
		engine090MethodTabQuerySelector = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.query-selector"];
		engine090MethodTabQuerySelectorAll = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.query-selector-all"];
		engine090MethodTabSetFileInput = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-file-input"];
		engine090MethodTabSetExtraHeaders = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-extra-headers"];
		engine090MethodTabSetBlockedUrls = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-blocked-urls"];
		engine090MethodTabStopLoading = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.stop-loading"];
		engine090MethodTabScreenshot = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.screenshot"];
		engine090MethodTabDispatchInput = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.dispatch-input"];
		engine090MethodTabSetIdentity = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-identity"];
		engine090MethodTabUserAgent = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.user-agent"];
		engine090MethodTabSetViewport = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-viewport"];
		engine090MethodTabSetDeviceScaleFactor = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.set-device-scale-factor"];
		engine090MethodTabDeviceScaleFactor = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.device-scale-factor"];
		engine090MethodTabRender = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.render"];
		engine090MethodTabStep = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.step"];
		engine090MethodTabEvents = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.events"];
		engine090MethodTabTitle = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.title"];
		engine090MethodTabText = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.text"];
		engine090MethodTabSessionStorage = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.session-storage"];
		engine090MethodTabClearSessionStorage = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.clear-session-storage"];
		engine090MethodTabExportTabState = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.export-tab-state"];
		engine090MethodTabImportTabState = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.import-tab-state"];
		engine090MethodTabWindowId = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.window-id"];
		engine090MethodTabWindowOpener = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.window-opener"];
		engine090MethodTabIsClosed = exports1["tinybrowser:browser/engine@0.9.0#[method]tab.is-closed"];
		engine090ConstructorCdpSession = exports1["tinybrowser:browser/engine@0.9.0#[constructor]cdp-session"];
		engine090MethodCdpSessionHandleMessage = exports1["tinybrowser:browser/engine@0.9.0#[method]cdp-session.handle-message"];
		engine090MethodCdpSessionTakeOutbound = exports1["tinybrowser:browser/engine@0.9.0#[method]cdp-session.take-outbound"];
		engine090MethodCdpSessionNextDeadline = exports1["tinybrowser:browser/engine@0.9.0#[method]cdp-session.next-deadline"];
		engine090MethodCdpSessionStep = exports1["tinybrowser:browser/engine@0.9.0#[method]cdp-session.step"];
		engine090ConstructorWebdriverCore = exports1["tinybrowser:browser/engine@0.9.0#[constructor]webdriver-core"];
		engine090MethodWebdriverCoreHandleClassic = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.handle-classic"];
		engine090MethodWebdriverCoreHasSession = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.has-session"];
		engine090MethodWebdriverCoreOpenBidi = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.open-bidi"];
		engine090MethodWebdriverCoreCloseBidi = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.close-bidi"];
		engine090MethodWebdriverCoreHandleBidi = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.handle-bidi"];
		engine090MethodWebdriverCoreTakeOutbound = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.take-outbound"];
		engine090MethodWebdriverCoreShutdownRequested = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.shutdown-requested"];
		engine090MethodWebdriverCoreNextDeadline = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.next-deadline"];
		engine090MethodWebdriverCoreStep = exports1["tinybrowser:browser/engine@0.9.0#[method]webdriver-core.step"];
		engine090RegisterFont = exports1["tinybrowser:browser/engine@0.9.0#register-font"];
		engine090Step = exports1["tinybrowser:browser/engine@0.9.0#step"];
		engine090CdpVersion = exports1["tinybrowser:browser/engine@0.9.0#cdp-version"];
		engine090CdpList = exports1["tinybrowser:browser/engine@0.9.0#cdp-list"];
		engine090CdpProtocol = exports1["tinybrowser:browser/engine@0.9.0#cdp-protocol"];
		engine090CompleteFetch = exports1["tinybrowser:browser/engine@0.9.0#complete-fetch"];
		let engine090 = {
			CdpSession,
			Context,
			Tab,
			WebdriverCore,
			cdpList,
			cdpProtocol,
			cdpVersion,
			completeFetch,
			registerFont,
			step
		};
		return {
			_util: {
				stop: _stopInstance.bind(void 0, _jcoComponentStopContext),
				whenIdle: _whenIdle.bind(void 0, _jcoComponentIdleContext),
				isComponentError: (value) => value instanceof ComponentError
			},
			engine: engine090,
			"tinybrowser:browser/engine@0.9.0": engine090
		};
	})();
	let promise, resolve, reject;
	function normalizeInstantiationError(e) {
		if (WebAssembly !== void 0 && typeof WebAssembly.SuspendError == "function" && e instanceof WebAssembly.SuspendError) return new WebAssembly.RuntimeError("cannot block a synchronous task before returning");
		return e;
	}
	function runNext(value) {
		try {
			let done;
			do
				({value, done} = gen.next(value));
			while (!(value instanceof Promise) && !done);
			if (done) {
				if (resolve) return resolve(value);
				else return value;
			}
			promise ||= new Promise((_resolve, _reject) => (resolve = _resolve, reject = _reject));
			value.then((nextVal) => done ? resolve() : runNext(nextVal), (e) => reject(normalizeInstantiationError(e)));
		} catch (e) {
			e = normalizeInstantiationError(e);
			if (reject) reject(e);
			else throw e;
		}
	}
	let maybeSyncReturn = runNext(null);
	return promise || maybeSyncReturn;
}
export const _util = {};
