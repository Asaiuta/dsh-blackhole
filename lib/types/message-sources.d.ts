export interface MessageSourceLike {
    readonly kind?: string;
    readonly form?: string;
}
export declare function isTransientContextSource(source: MessageSourceLike | undefined): boolean;
export declare function isHarnessContextSource(source: MessageSourceLike | undefined): boolean;
