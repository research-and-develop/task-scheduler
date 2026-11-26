export class TaskSchedulerError extends Error {
    public code: string;

    constructor(message: string, errorCode: string) {
        super(message);

        // Set the prototype explicitly. This is important for checking
        // the type of your custom error later.
        Object.setPrototypeOf(this, TaskSchedulerError.prototype);

        // Set the name of the error for better stack traces
        this.name = 'TaskSchedulerError';
        this.code = errorCode;
    }
}
