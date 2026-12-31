export {};

const { AsyncLocalStorage } = require('node:async_hooks');

interface AutomationLockStore {
    exclusive: true;
    active: boolean;
}

interface AutomationQueueItem<T = any> {
    taskName: string;
    taskFn: () => T | PromiseLike<T>;
    options: { detached?: boolean; priority?: boolean };
    resolve: (value: T) => void;
    reject: (reason?: any) => void;
}

const storage: any = new AsyncLocalStorage();
const queue: AutomationQueueItem[] = [];
let processing = false;
let running = false;

function scheduleNext(): void {
    if (processing || queue.length === 0) return;
    // 前台页面读取与手动操作（priority: true）优先于排队中的后台巡查任务，
    // 等当前正在执行的单个任务结束后立即插队运行，避免后台长队列拖慢前台响应。
    let index = queue.findIndex(item => item.options.priority === true);
    if (index < 0) index = 0;
    const [item] = queue.splice(index, 1);
    processing = true;
    running = true;
    (async () => {
        const taskStore: AutomationLockStore = { exclusive: true, active: true };
        try {
            const result = await storage.run(taskStore, item.taskFn);
            item.resolve(result);
        } catch (error) {
            item.reject(error);
        } finally {
            taskStore.active = false;
            running = false;
            processing = false;
            scheduleNext();
        }
    })();
}

function runExclusiveAutomationTask<T>(
    taskName: string,
    taskFn: () => T | PromiseLike<T>,
    options: { detached?: boolean; priority?: boolean } = {},
): Promise<T> {
    const store: AutomationLockStore | undefined = storage.getStore();
    if (!options.detached && store && store.exclusive && store.active) return Promise.resolve(taskFn());

    return new Promise<T>((resolve, reject) => {
        queue.push({ taskName, taskFn, options, resolve, reject });
        scheduleNext();
    });
}

function isAutomationTaskRunning(): boolean {
    return running;
}

module.exports = {
    runExclusiveAutomationTask,
    isAutomationTaskRunning,
};
